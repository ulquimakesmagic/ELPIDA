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

    function exactInput(ExactInputParams calldata p) external payable returns (uint256 out) {
        require(msg.sender == distributor && p.recipient == distributor && msg.value == 0);
        require(p.amountIn > 0 && p.amountIn <= uint128(type(int128).max) && p.amountOutMinimum > 0);
        require(keccak256(p.path) == keccak256(abi.encodePacked(WETH, uint24(0), USDC)));
        out = abi.decode(manager.unlock(abi.encode(p.amountIn)), (uint256));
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
