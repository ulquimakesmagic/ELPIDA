// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ElpidaV2UsdcDistributor, IUsdcSwapRouter} from "../v2/ElpidaV2UsdcDistributor.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface IInkFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

address constant MANAGER = 0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32;
address constant WETH = 0x4200000000000000000000000000000000000006;
address constant USDC = 0x2D270e6886d130D724215A266106e6832161EAEd;
address constant HOOK = 0xe449E013004DB4a5681E9622ca10c5Ba0eA610cc;

/// One adapter per distributor. The zero path marker denotes the pinned dynamic fee pool.
contract InkPayoutRouter is IUsdcSwapRouter {
    address public immutable distributor;
    IPoolManager private constant manager = IPoolManager(MANAGER);

    constructor() {
        require(block.chainid == 57073 && HOOK.code.length > 0 && MANAGER.code.length > 0);
        distributor = msg.sender;
    }

    function price(IInkFeed feed, uint256 maxAge) private view returns (uint256) {
        (uint80 id, int256 answer, , uint256 updated, uint80 answered) = feed.latestRoundData();
        require(feed.decimals() == 8 && id > 0 && answered >= id && answer > 0 && answer <= type(int96).max, "invalid price");
        require(updated != 0 && updated <= block.timestamp && block.timestamp - updated <= maxAge, "stale price");
        return uint256(answer);
    }

    function oracleMinimum(uint256 amount) public view returns (uint256) {
        require(amount > 0 && amount <= uint128(type(int128).max));
        (uint80 id, int256 status, uint256 since, uint256 updated, uint80 answered) =
            IInkFeed(0xFB6acA74A4069b69C4383e8BE8f7D34e4aFeC3Fb).latestRoundData();
        require(id > 0 && answered >= id && status == 0 && since > 0 && since <= updated &&
            updated <= block.timestamp && block.timestamp - since > 1 hours, "sequencer unavailable");
        uint256 eth = price(IInkFeed(0x963d5d3aD2Dfd3fe759d376fF62A0963176DBdF5), 2 hours);
        uint256 usdc = price(IInkFeed(0x89991637dbaCd0999dE1bc8e86330302EAd2CD89), 12 hours);
        // Both prices have eight decimals. Round up from wei to USDC micro-units.
        uint256 denominator = usdc * 1e12 * 100;
        return (amount * eth * 97 + denominator - 1) / denominator;
    }

    function exactInput(ExactInputParams calldata p) external payable returns (uint256 out) {
        require(msg.sender == distributor && p.recipient == distributor && msg.value == 0);
        require(p.amountIn > 0 && p.amountIn <= uint128(type(int128).max) && p.amountOutMinimum > 0);
        require(keccak256(p.path) == keccak256(abi.encodePacked(WETH, uint24(0), USDC)));
        uint256 floor = oracleMinimum(p.amountIn);
        out = abi.decode(manager.unlock(abi.encode(p.amountIn)), (uint256));
        require(out >= floor, "below oracle minimum");
        require(out >= p.amountOutMinimum);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == MANAGER);
        uint256 amount = abi.decode(data, (uint256));
        PoolKey memory key = PoolKey(Currency.wrap(USDC), Currency.wrap(WETH), 0x800000, 1, IHooks(HOOK));
        // WETH is currency1. Reject partial execution and settle only the precise debit.
        BalanceDelta delta = manager.swap(key, SwapParams(false, -int256(amount),
            TickMath.MAX_SQRT_PRICE - 1), "");
        require(int256(delta.amount1()) == -int256(amount) && delta.amount0() > 0);
        uint256 out = uint128(delta.amount0());
        manager.sync(key.currency1);
        require(IERC20(WETH).transferFrom(distributor, MANAGER, amount));
        require(manager.settle() == amount);
        manager.take(key.currency0, distributor, out);
        return abi.encode(out);
    }
}

/// Same claims, reserves, approvals and balance-delta checks as the existing distributor.
contract InkPayout is ElpidaV2UsdcDistributor {
    constructor(address keeper, uint256 period_, uint256 genesis_, address source_)
        ElpidaV2UsdcDistributor(keeper, period_, genesis_, "trader-airdrop", USDC,
            address(new InkPayoutRouter()), WETH, source_, false) {}
}
