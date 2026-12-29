// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

// A test sale, run only inside eth_call and never deployed: sell-check.mjs lends this code, and some of the network's
// coin, to an address that has neither, for the length of one read. It buys a little of a token from its main pool and
// sells it back the way a router does (approve, then transferFrom to the pool), so a token that lets people buy and not
// sell shows itself. A pool paired with something other than the network's coin lends the tokens first (a flash swap, or
// take on Uniswap v4) and gets them back in the same call.
contract SellCheck {
    error Seen(uint256 got, uint256 landed, bool refused);

    // How a check ended.
    uint8 constant NOTHING = 0; // no buy went through: this says nothing about selling
    uint8 constant SOLD = 1;    // bought and sold back in full
    uint8 constant REFUSED = 2; // bought, and the token would not go back to the pool
    uint8 constant MOVED = 3;   // the token went back to the pool, without a full sale
    uint8 constant STUCK = 4;   // lent by the pool, and the token would not go back while the pool was still open

    address private pool;
    address private token;
    address private paid;
    uint8 private mode; // 1: a V3 swap asks for its payment, 2: a lent token to give back

    receive() external payable {}

    /// `wrapped` is the network's wrapped coin when the pool is paired with it, else zero.
    function check(address pool_, address token_, address wrapped, bool v4) external returns (uint8 how, uint256 got, uint256 landed) {
        (pool, token) = (pool_, token_);
        if (!v4 && wrapped != address(0)) {
            try this.buy(wrapped) returns (uint256 bought) {
                if (bought > 1) {
                    got = bought / 2;
                    try this.sell(wrapped, got) returns (uint256 arrived) { return (SOLD, got, arrived); } catch {}
                    try this.give(got) returns (uint256 arrived) { return (MOVED, got, arrived); } catch { return (REFUSED, got, 0); }
                }
            } catch {}
        }
        mode = 2;
        bytes memory out = v4 ? _call(pool_, abi.encodeWithSignature("unlock(bytes)", "")) : _borrow();
        if (out.length != 100 || bytes4(out) != Seen.selector) return (NOTHING, 0, 0);
        bool refused;
        assembly { got := mload(add(out, 36)) landed := mload(add(out, 68)) refused := mload(add(out, 100)) }
        return (refused ? STUCK : MOVED, got, landed);
    }

    // ---- a real buy and a real sale, for a pool paired with the network's coin

    function buy(address wrapped) external returns (uint256) {
        uint256 spend = _balance(wrapped, pool) / 1000;
        if (spend > 1 ether) spend = 1 ether;
        require(spend > 0);
        IWrapped(wrapped).deposit{value: spend}();
        uint256 before = _balance(token, address(this));
        if (_isV2()) { _send(wrapped, spend); _swapV2(wrapped, token); }
        else _swapV3(wrapped, spend);
        return _balance(token, address(this)) - before;
    }

    function sell(address wrapped, uint256 amount) external returns (uint256 landed) {
        uint256 before = _balance(wrapped, address(this));
        if (_isV2()) { _approveAndPull(amount); landed = _swapV2(token, wrapped); }
        else { _swapV3(token, amount); landed = amount; }
        require(_balance(wrapped, address(this)) > before);
    }

    function give(uint256 amount) external returns (uint256) {
        uint256 before = _balance(token, pool);
        _approveAndPull(amount);
        return _balance(token, pool) - before;
    }

    function _isV2() private view returns (bool) {
        (bool ok, bytes memory out) = pool.staticcall(abi.encodeWithSignature("getReserves()"));
        return ok && out.length >= 64;
    }

    function _swapV2(address from, address to) private returns (uint256 arrived) {
        (uint256 r0, uint256 r1) = IPair(pool).getReserves();
        bool first = IPair(pool).token0() == from;
        (uint256 rIn, uint256 rOut) = first ? (r0, r1) : (r1, r0);
        arrived = _balance(from, pool) - rIn;
        // 2% under the pool's own price leaves room for any pool fee.
        uint256 out = arrived * 98 * rOut / (rIn * 100 + arrived * 98);
        require(out > 0);
        to;
        IPair(pool).swap(first ? 0 : out, first ? out : 0, address(this), "");
    }

    function _swapV3(address from, uint256 amount) private {
        (paid, mode) = (from, 1);
        bool zeroForOne = IPair(pool).token0() == from;
        IPool(pool).swap(address(this), zeroForOne, int256(amount), zeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341, "");
        mode = 0;
    }

    // ---- the pool lends the token and takes it back

    function _borrow() private returns (bytes memory) {
        uint256 amount = _balance(token, pool) / 10000;
        if (amount == 0) return "";
        bool first = IPair(pool).token0() == token;
        if (_isV2()) return _call(pool, abi.encodeCall(IPair.swap, (first ? amount : 0, first ? 0 : amount, address(this), "x")));
        return _call(pool, abi.encodeCall(IPool.swap, (address(this), !first, -int256(amount), !first ? 4295128740 : 1461446703485210103287273052203988822378723970341, "x")));
    }

    /// Every pool's callback, whatever its name.
    fallback() external {
        require(msg.sender == pool);
        if (mode == 1) {
            (int256 a, int256 b) = abi.decode(msg.data[4:], (int256, int256));
            uint256 owed = uint256(a > 0 ? a : b);
            if (paid == token) _approveAndPull(owed); else _send(paid, owed);
            return;
        }
        require(mode == 2);
        uint256 before = _balance(token, address(this));
        // A V2 or V3 pool has sent the token by now; Uniswap v4's manager sends it when asked.
        if (bytes4(msg.data) == bytes4(keccak256("unlockCallback(bytes)"))) {
            uint256 ask = _balance(token, pool) / 1000000;
            IManager(pool).take(token, address(this), ask);
            before = _balance(token, address(this)) - before;
        }
        uint256 got = before;
        require(got > 0);
        try this.give(got) returns (uint256 landed) { revert Seen(got, landed, false); } catch { revert Seen(got, 0, true); }
    }

    // ---- token calls, for tokens that return nothing too

    function _approveAndPull(uint256 amount) private {
        _ok(token, abi.encodeWithSignature("approve(address,uint256)", address(this), amount));
        _ok(token, abi.encodeWithSignature("transferFrom(address,address,uint256)", address(this), pool, amount));
    }
    function _send(address asset, uint256 amount) private { _ok(asset, abi.encodeWithSignature("transfer(address,uint256)", pool, amount)); }
    function _ok(address to, bytes memory data) private {
        (bool ok, bytes memory out) = to.call(data);
        require(ok && (out.length == 0 || abi.decode(out, (bool))));
    }
    function _call(address to, bytes memory data) private returns (bytes memory out) { (, out) = to.call(data); }
    function _balance(address asset, address who) private view returns (uint256) { return IERC20(asset).balanceOf(who); }
}

interface IERC20 { function balanceOf(address) external view returns (uint256); }
interface IWrapped { function deposit() external payable; }
interface IPair {
    function token0() external view returns (address);
    function getReserves() external view returns (uint256, uint256);
    function swap(uint256, uint256, address, bytes calldata) external;
}
interface IPool { function swap(address, bool, int256, uint160, bytes calldata) external; }
interface IManager { function take(address, address, uint256) external; }
