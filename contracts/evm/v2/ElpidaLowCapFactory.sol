// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "@openzeppelin/contracts/utils/math/Math.sol";
import {ElpidaV2Token} from "./ElpidaV2Token.sol";
import {ElpidaLowCapHook} from "./ElpidaLowCapHook.sol";

interface IV2Quote {
    function decimals() external view returns (uint8);
    function balanceOf(address) external view returns (uint256);
    function transferFrom(address, address, uint256) external returns (bool);
}

interface ILowCapUsdFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @notice ELPIDA low-cap launchpad (Malik, 7 December 2026; NOT AUDITED): the V2.3 launchpad with two changes, a
/// smaller curve and no launch fee. It runs next to the V2.3 factory on each chain; V2.3 is untouched. Terms:
///  - starts at `startMcapUsd` and graduates at `graduationMcapUsd` (default $3,000 → $30,000, ×10), both whole dollars
///    fixed at deployment, in the same locked Uniswap v4 pool: no migration, no second pool, no sell wall;
///  - NO launch fee: a launch costs gas plus whatever the creator chooses to buy first;
///  - everything else is ElpidaV2Factory with the V2.3 hook's economics: the creator picks the token's fee (hook
///    minimum to 4.00%, 1.25% default), an optional first buy of at most 3% of the supply, 50% traders / 30% creator
///    / 20% treasury, anti-snipe fee, tickers of 1-10 ASCII letters or digits, launch controls (guardian, pause, daily cap).
/// The `launch` signature and the views the site reads (`launchFee`, `price`, `nativeVirtualQuote`, `quoteVirtual`,
/// `launchesLeftToday`, `requiresMetadata`, `testSized`) match ElpidaV2Factory, so the same ABI drives both.
/// Pricing is local to this contract: ElpidaUsdPricing is not inherited because its `launchFee()` is a $10 quote.
contract ElpidaLowCapFactory {
    uint256 public constant TOKEN_SUPPLY = 1_000_000_000 ether;
    uint256 public constant MODEL_VERSION = 24;
    uint256 public constant METADATA_VERSION = 1;
    uint256 public constant DEFAULT_FEE_BPS = 125;
    uint256 public constant STOCK_FEEDS_VERSION = 1;
    uint256 public constant MAX_STOCK_FEED_AGE = 4 days;
    uint256 public constant LAUNCH_CONTROLS_VERSION = 1;
    address public immutable treasury;
    /// Starting and graduation market caps in whole US dollars. The curve is ×(graduation / start).
    uint256 public immutable startMcapUsd;
    uint256 public immutable graduationMcapUsd;
    bool private immutable metadataRequired;
    ElpidaLowCapHook public hook;
    mapping(address => bool) public isElpidaToken;
    mapping(address => string) public tokenMetadataURI;
    /// Virtual quote (raw units) for each team-approved ERC-20 quote; 0 means not approved. Set once per asset.
    mapping(address => uint256) public approvedQuotes;
    uint256 public launches;
    struct QuoteFeed { address feed; uint64 maxAge; uint8 feedDecimals; uint8 assetDecimals; }
    mapping(address => QuoteFeed) public quoteFeeds;
    bool private entered;
    address public guardian;
    bool public launchesPaused;
    /// Most launches per UTC day; 0 means no cap. The only brake on spam while launching is free: keep it set.
    uint256 public dailyLaunchCap;
    mapping(uint256 => uint256) public launchesOnDay;

    // Pricing (same behaviour as ElpidaUsdPricing, which prices the V2 factory's $10 fee; here it prices only the
    // native virtual quote). Set once by the treasury.
    ILowCapUsdFeed public usdFeed;
    /// The chain's dollar, kept for readers of ElpidaV2Factory.feeUsdc; no fee is ever charged in it.
    address public feeUsdc;
    uint256 public maxPriceAge;

    error PricingFixed(); error OracleConfiguration(); error OracleUnavailable(); error InvalidOracleRound(); error StaleOraclePrice();

    event UsdPricingConfigured(address feed, uint256 maxAge, address usdc);
    event GuardianSet(address indexed guardian);
    event LaunchesPaused(bool paused, address indexed by);
    event DailyLaunchCapSet(uint256 cap);
    event HookSet(address indexed hook);
    event QuoteApproved(address indexed asset, uint256 virtualQuote);
    event FeedQuoteApproved(address indexed asset, address indexed feed, uint256 maxAge);
    event MetadataPublished(address indexed token, string uri);
    event Launched(address indexed creator, address indexed token, address indexed quote, uint256 feeBps, uint256 firstBuy, uint256 bought);

    constructor(address treasury_, uint256 startMcapUsd_, uint256 graduationMcapUsd_, bool requireMetadata_) {
        require(treasury_ != address(0), "zero address");
        // Whole dollars, a curve of at least ×2 and at most ×1,000 (the hook checks the tick width for the same multiple).
        require(startMcapUsd_ >= 1 && startMcapUsd_ <= 1_000_000, "start market cap");
        require(graduationMcapUsd_ >= startMcapUsd_ * 2 && graduationMcapUsd_ <= startMcapUsd_ * 1000, "graduation market cap");
        treasury = treasury_; startMcapUsd = startMcapUsd_; graduationMcapUsd = graduationMcapUsd_; metadataRequired = requireMetadata_;
    }

    function requiresMetadata() public view returns (bool) { return metadataRequired; }
    /// Test-sized means a start of $100 or less (a test network deployment).
    function testSized() external view returns (bool) { return startMcapUsd <= 100; }
    /// There is no launch fee. Kept so a reader of ElpidaV2Factory.launchFee() gets an honest zero.
    function launchFee() external pure returns (uint256) { return 0; }

    /// The curve's virtual token reserve: vT = r·S/(r-1) with r = graduation / start, i.e. S·graduation/(graduation-start).
    function virtualToken() public view returns (uint256) {
        return Math.mulDiv(TOKEN_SUPPLY, graduationMcapUsd, graduationMcapUsd - startMcapUsd);
    }

    // ---- pricing ----

    function configureUsdPricing(address feed, uint256 maxAge, address usdc) external {
        if (!(msg.sender == treasury && address(usdFeed) == address(0))) revert PricingFixed();
        if (!(feed.code.length > 0 && maxAge > 0 && maxAge <= 1 days)) revert OracleConfiguration();
        if (!(ILowCapUsdFeed(feed).decimals() <= 18)) revert OracleConfiguration();
        if (usdc != address(0)) if (!(usdc.code.length > 0 && IV2Quote(usdc).decimals() - 6 <= 12)) revert OracleConfiguration();
        usdFeed = ILowCapUsdFeed(feed); maxPriceAge = maxAge; feeUsdc = usdc;
        price(); emit UsdPricingConfigured(feed, maxAge, usdc);
    }

    function price() public view returns (uint256 answer, uint256 updatedAt, uint8 decimals) {
        if (address(usdFeed) == address(0)) revert OracleUnavailable();
        (uint80 round, int256 value,, uint256 timestamp, uint80 answered) = usdFeed.latestRoundData();
        if (!(value > 0 && round > 0 && answered >= round && timestamp > 0 && timestamp <= block.timestamp)) revert InvalidOracleRound();
        if (!(block.timestamp - timestamp <= maxPriceAge)) revert StaleOraclePrice();
        return (uint256(value), timestamp, usdFeed.decimals());
    }

    function nativeUsdAmount(uint256 dollars) public view returns (uint256) {
        (uint256 answer,, uint8 d) = price();
        return Math.mulDiv(dollars * 1 ether, 10 ** d, answer, Math.Rounding.Ceil);
    }

    /// Native virtual reserve for a new launch: the starting market cap times graduation/(graduation-start), at the
    /// current oracle price (vQ = start · vT / S).
    function nativeVirtualQuote() public view returns (uint256) {
        return Math.mulDiv(nativeUsdAmount(startMcapUsd), graduationMcapUsd, graduationMcapUsd - startMcapUsd, Math.Rounding.Ceil);
    }

    // ---- setup and controls ----

    /// Once: the hook is deployed separately at an address whose low bits carry its permissions. It must share this
    /// factory's treasury and the curve's virtual token (the hook's constructor ties its sale width to the same multiple).
    function setHook(address hook_) external {
        require(msg.sender == treasury && address(hook) == address(0), "owner only/set");
        require(ElpidaLowCapHook(hook_).factory() == address(this) && ElpidaLowCapHook(hook_).protocolTreasury() == treasury, "hook");
        require(ElpidaLowCapHook(hook_).VIRTUAL_TOKEN() == virtualToken(), "curve");
        hook = ElpidaLowCapHook(hook_); emit HookSet(hook_);
    }

    function setGuardian(address guardian_) external {
        require(msg.sender == treasury, "owner only"); guardian = guardian_; emit GuardianSet(guardian_);
    }

    /// Stops new launches (treasury or guardian). Only the treasury resumes them.
    function pauseLaunches() external {
        require(msg.sender == treasury || (msg.sender == guardian && guardian != address(0)), "owner/guardian only");
        launchesPaused = true; emit LaunchesPaused(true, msg.sender);
    }

    function resumeLaunches() external {
        require(msg.sender == treasury, "owner only"); launchesPaused = false; emit LaunchesPaused(false, msg.sender);
    }

    function setDailyLaunchCap(uint256 cap) external {
        require(msg.sender == treasury, "owner only"); dailyLaunchCap = cap; emit DailyLaunchCapSet(cap);
    }

    /// Launches still possible today under the cap (type(uint256).max when uncapped, 0 while paused).
    function launchesLeftToday() external view returns (uint256) {
        if (launchesPaused) return 0;
        if (dailyLaunchCap == 0) return type(uint256).max;
        uint256 used = launchesOnDay[block.timestamp / 1 days];
        return used >= dailyLaunchCap ? 0 : dailyLaunchCap - used;
    }

    /// Team-approved, immutable ERC-20 quote (USDC, an Ondo stock): its virtual quote in raw units, i.e. the starting
    /// market cap × graduation/(graduation-start) in that asset.
    function approveQuote(address asset, uint256 virtualQuote_) external {
        require(msg.sender == treasury && asset.code.length > 0 && virtualQuote_ > 0 && approvedQuotes[asset] == 0 && quoteFeeds[asset].feed == address(0), "quote approval");
        uint8 d = IV2Quote(asset).decimals(); require(d >= 6 && d <= 18, "quote decimals");
        approvedQuotes[asset] = virtualQuote_; emit QuoteApproved(asset, virtualQuote_);
    }

    /// Team-approved, immutable ERC-20 quote priced at each launch by `feed` (USD per whole token, at most `maxAge` old).
    function approvePricedQuote(address asset, address feed, uint256 maxAge) external {
        require(msg.sender == treasury && asset.code.length > 0 && feed.code.length > 0 && approvedQuotes[asset] == 0 && quoteFeeds[asset].feed == address(0), "quote approval");
        require(maxAge > 0 && maxAge <= MAX_STOCK_FEED_AGE, "feed age");
        uint8 d = IV2Quote(asset).decimals(); require(d >= 6 && d <= 18, "quote decimals");
        uint8 fd = ILowCapUsdFeed(feed).decimals(); require(fd <= 18, "feed decimals");
        quoteFeeds[asset] = QuoteFeed(feed, uint64(maxAge), fd, d);
        quoteVirtual(asset);
        emit FeedQuoteApproved(asset, feed, maxAge);
    }

    /// The virtual quote a launch paired with `asset` would get now (raw units); 0 if the asset is not approved.
    function quoteVirtual(address asset) public view returns (uint256) {
        if (asset == address(0)) return nativeVirtualQuote();
        QuoteFeed memory q = quoteFeeds[asset];
        if (q.feed == address(0)) return approvedQuotes[asset];
        (uint80 round, int256 value,, uint256 timestamp, uint80 answered) = ILowCapUsdFeed(q.feed).latestRoundData();
        require(value > 0 && round > 0 && answered >= round && timestamp > 0 && timestamp <= block.timestamp, "stock price");
        require(block.timestamp - timestamp <= q.maxAge, "stock price stale");
        return Math.mulDiv(startMcapUsd * graduationMcapUsd * 10 ** q.assetDecimals, 10 ** q.feedDecimals, (graduationMcapUsd - startMcapUsd) * uint256(value), Math.Rounding.Ceil);
    }

    // ---- launch ----

    /// Launches a token for no fee. `asset`: 0 for the native coin or an approved quote. `feeBps`: the token's fee for
    /// good, from hook.minFeeBps() to 400. `firstBuy`: in the quote (native: exactly msg.value; ERC-20: pulled from the
    /// caller, msg.value must be 0). `uri`: the token details (ipfs://, required where requiresMetadata()). `inUsdc`
    /// exists only for ABI parity with ElpidaV2Factory and must be false: there is no fee to pay.
    function launch(string calldata name_, string calldata symbol_, address asset, uint256 feeBps, uint256 firstBuy, uint256 minOut, address reward, string calldata uri, bool inUsdc) external payable returns (address token, uint256 bought) {
        require(!entered, "reentrancy"); entered = true;
        require(address(hook) != address(0) && reward != address(0), "hook/reward");
        require(!launchesPaused, "launches paused");
        require(!inUsdc, "no launch fee");
        require(msg.value == (asset == address(0) ? firstBuy : 0), "value");
        if (dailyLaunchCap != 0) require(++launchesOnDay[block.timestamp / 1 days] <= dailyLaunchCap, "daily launch cap");
        _checkName(name_); _checkSymbol(symbol_);
        if (bytes(uri).length > 0) _checkUri(uri); else require(!metadataRequired, "metadata required");
        uint256 vq = quoteVirtual(asset);
        require(vq > 0, "quote not approved");
        token = _deployToken(name_, symbol_, asset);
        if (asset != address(0) && firstBuy > 0) {
            uint256 before = IV2Quote(asset).balanceOf(address(hook));
            require(IV2Quote(asset).transferFrom(msg.sender, address(hook), firstBuy), "first buy");
            require(IV2Quote(asset).balanceOf(address(hook)) - before == firstBuy, "unsupported quote");
        }
        bought = hook.launch{value: asset == address(0) ? firstBuy : 0}(token, asset, reward, msg.sender, vq, feeBps, firstBuy, minOut);
        isElpidaToken[token] = true;
        if (bytes(uri).length > 0) { tokenMetadataURI[token] = uri; emit MetadataPublished(token, uri); }
        emit Launched(msg.sender, token, asset, feeBps, firstBuy, bought);
        entered = false;
    }

    /// CREATE2 with the first salt that puts the token's address above the quote's, so the quote is always the pool's
    /// currency0 (for the native coin, address 0, any salt does). Expected tries: one or two.
    function _deployToken(string calldata name_, string calldata symbol_, address quote) private returns (address token) {
        bytes memory init = abi.encodePacked(type(ElpidaV2Token).creationCode, abi.encode(name_, symbol_, TOKEN_SUPPLY, address(hook)));
        bytes32 codeHash = keccak256(init);
        uint256 n = launches++;
        for (uint256 i = 0; i < 256; i++) {
            bytes32 salt = keccak256(abi.encode(msg.sender, n, i));
            address predicted = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, codeHash)))));
            if (uint160(predicted) <= uint160(quote) || predicted.code.length > 0) continue;
            assembly ("memory-safe") { token := create2(0, add(init, 0x20), mload(init), salt) }
            require(token == predicted, "token deploy");
            return token;
        }
        revert("token address");
    }

    function _checkName(string calldata name_) private pure {
        uint256 n = bytes(name_).length; require(n >= 1 && n <= 64, "name length");
    }

    /// Spec §6.2: ^[A-Za-z0-9]{1,10}$. Stored as typed; duplicates are allowed.
    function _checkSymbol(string calldata symbol_) private pure {
        bytes calldata s = bytes(symbol_);
        require(s.length >= 1 && s.length <= 10, "ticker");
        for (uint256 i = 0; i < s.length; i++) {
            bytes1 c = s[i];
            require((c >= "0" && c <= "9") || (c >= "A" && c <= "Z") || (c >= "a" && c <= "z"), "ticker");
        }
    }

    function _checkUri(string memory uri) private pure {
        bytes memory value = bytes(uri); require(value.length >= 16 && value.length <= 128, "metadata URI length");
        require(value[0] == 'i' && value[1] == 'p' && value[2] == 'f' && value[3] == 's' && value[4] == ':' && value[5] == '/' && value[6] == '/', "IPFS URI required");
    }
}
