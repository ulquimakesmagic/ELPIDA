// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IElysiumInbox} from "./ElpidaElysiumHypeUsdFeed.sol";

interface IXStockStreamsVerifier {
    function verify(bytes calldata signedReport, bytes calldata feeToken) external payable returns (bytes memory);
}

interface IXStockWrapper {
    function asset() external view returns (address);
    function decimals() external view returns (uint8);
    function convertToAssets(uint256 shares) external view returns (uint256);
}

interface IXStock {
    function decimals() external view returns (uint8);
    function getCurrentMultiplier() external view returns (uint256);
}

struct XStockUsdRound {
    uint32 observedAt;
    uint32 pricedAt;
    uint32 validUntil;
    int256 answer;
}

uint32 constant XSTOCK_MAX_PRICE_AGE = 15 minutes;

/// @notice Chainlink-compatible feed for a bridged, 18-decimal wrapped xStock on Elysium.
contract ElpidaElysiumXStockUsdFeed {
    uint160 private constant ALIAS_OFFSET = uint160(0x1111000000000000000000000000000000001111);
    uint8 public constant decimals = 18;
    uint32 public constant MAX_PRICE_AGE = XSTOCK_MAX_PRICE_AGE;

    address public immutable aliasedPublisher;
    address public immutable token;
    string public description;
    XStockUsdRound private latest;

    error BadConfiguration();
    error UnauthorizedPublisher();
    error InvalidRound();
    error EarlierRound();

    event RoundReceived(uint32 indexed observedAt, uint32 pricedAt, uint32 validUntil, int256 answer);

    constructor(address publisher, address token_, string memory description_) {
        if (publisher == address(0) || token_.code.length == 0 || IXStock(token_).decimals() != decimals
            || bytes(description_).length == 0 || bytes(description_).length > 96) revert BadConfiguration();
        unchecked { aliasedPublisher = address(uint160(publisher) + ALIAS_OFFSET); }
        token = token_;
        description = description_;
    }

    function receiveRound(XStockUsdRound calldata round) external {
        if (msg.sender != aliasedPublisher) revert UnauthorizedPublisher();
        if (round.pricedAt == 0 || round.answer <= 0 || round.pricedAt > round.observedAt
            || round.observedAt > block.timestamp || round.validUntil <= block.timestamp
            || round.validUntil > uint256(round.pricedAt) + MAX_PRICE_AGE) revert InvalidRound();
        if (round.observedAt <= latest.observedAt || round.pricedAt < latest.pricedAt) revert EarlierRound();
        latest = round;
        emit RoundReceived(round.observedAt, round.pricedAt, round.validUntil, round.answer);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        XStockUsdRound memory round = latest;
        if (round.validUntil <= block.timestamp) revert InvalidRound();
        return (round.observedAt, round.answer, round.pricedAt, round.pricedAt, round.observedAt);
    }
}

/// @notice Uses the real equity-market price from a verified v10 report and the current ERC-4626 conversion.
/// Any caller can pay the canonical HyperEVM Inbox to deliver the resulting price to the pinned Elysium receiver.
contract ElpidaXStockUsdPublisher {
    struct ReportV10 {
        bytes32 feedId;
        uint32 validFromTimestamp;
        uint32 observationsTimestamp;
        uint192 nativeFee;
        uint192 linkFee;
        uint32 expiresAt;
        uint64 lastUpdateTimestamp;
        int192 price;
        uint32 marketStatus;
        int192 currentMultiplier;
        int192 newMultiplier;
        uint32 activationDateTime;
        int192 tokenizedPrice;
    }

    uint32 private constant CORPORATE_ACTION_WINDOW = 15 minutes;

    IXStockStreamsVerifier public immutable verifier;
    IElysiumInbox public immutable inbox;
    IXStockWrapper public immutable wrapper;
    IXStock public immutable underlying;
    bytes32 public immutable feedId;
    address public immutable receiver;

    error BadConfiguration();
    error InvalidReport();

    event RoundQueued(uint32 indexed observedAt, uint256 indexed ticketId, uint32 pricedAt, uint32 validUntil, int256 answer);

    constructor(address verifier_, address inbox_, address wrapper_, address underlying_, bytes32 feedId_, address receiver_) {
        if (verifier_.code.length == 0 || inbox_.code.length == 0 || wrapper_.code.length == 0
            || underlying_.code.length == 0 || receiver_ == address(0) || bytes2(feedId_) != 0x000a
            || IXStockWrapper(wrapper_).asset() != underlying_ || IXStockWrapper(wrapper_).decimals() != 18
            || IXStock(underlying_).decimals() != 18) revert BadConfiguration();
        verifier = IXStockStreamsVerifier(verifier_);
        inbox = IElysiumInbox(inbox_);
        wrapper = IXStockWrapper(wrapper_);
        underlying = IXStock(underlying_);
        feedId = feedId_;
        receiver = receiver_;
    }

    function relay(bytes calldata signedReport, uint256 maxSubmissionCost, uint256 gasLimit, uint256 maxFeePerGas)
        external payable returns (uint256 ticketId)
    {
        bytes memory verified = verifier.verify(signedReport, "");
        if (verified.length != 13 * 32) revert InvalidReport();
        XStockUsdRound memory round = priceRound(abi.decode(verified, (ReportV10)));
        ticketId = inbox.createRetryableTicket{value: msg.value}(
            receiver, 0, maxSubmissionCost, msg.sender, msg.sender, gasLimit, maxFeePerGas,
            abi.encodeCall(ElpidaElysiumXStockUsdFeed.receiveRound, (round))
        );
        emit RoundQueued(round.observedAt, ticketId, round.pricedAt, round.validUntil, round.answer);
    }

    function priceRound(ReportV10 memory report) private view returns (XStockUsdRound memory round) {
        uint64 pricedAt = report.lastUpdateTimestamp / 1e9;
        if (report.feedId != feedId || report.marketStatus != 2 || report.price <= 0 || pricedAt == 0
            || report.validFromTimestamp == 0 || report.validFromTimestamp > report.observationsTimestamp
            || pricedAt > report.observationsTimestamp || report.observationsTimestamp > block.timestamp
            || report.currentMultiplier <= 0 || uint256(int256(report.currentMultiplier)) != underlying.getCurrentMultiplier()) {
            revert InvalidReport();
        }

        uint256 validUntil = Math.min(report.expiresAt, uint256(pricedAt) + XSTOCK_MAX_PRICE_AGE);
        if (report.activationDateTime != 0) {
            if (report.newMultiplier <= 0 || report.activationDateTime <= CORPORATE_ACTION_WINDOW) revert InvalidReport();
            validUntil = Math.min(validUntil, report.activationDateTime - CORPORATE_ACTION_WINDOW);
        }
        if (validUntil <= block.timestamp) revert InvalidReport();

        uint256 answer = Math.mulDiv(uint256(int256(report.price)), wrapper.convertToAssets(1 ether), 1 ether);
        if (answer == 0 || answer > uint256(type(int256).max)) revert InvalidReport();
        round = XStockUsdRound(report.observationsTimestamp, uint32(pricedAt), uint32(validUntil), int256(answer));
    }
}
