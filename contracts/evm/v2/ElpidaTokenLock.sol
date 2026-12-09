// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Elpida token lock (NOT AUDITED). Malik, 9 December 2026: a creator can lock part of a token's supply until a
/// date of their choosing, from the token page, so holders can see that supply cannot be sold before then.
///
/// One contract per chain, for any standard ERC-20. Whoever locks owns the lock. The owner can push the unlock date
/// later (never earlier) and, once the date has passed, withdraw the whole amount to their own wallet. Nobody else can
/// move a locked token: there is no owner of this contract, no admin, no fee, no pause and no early exit. The amount
/// recorded is what this contract actually received, so a token that takes a fee on transfer is recorded net of it.
/// Tokens that change balances by themselves (rebasing tokens) are not supported.
contract ElpidaTokenLock is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant VERSION = 1;
    /// The latest unlock date a lock may have, counted from now: ten years. Stops a typo from locking for centuries.
    uint256 public constant MAX_LOCK = 3650 days;

    struct Lock {
        address token;
        address owner;
        uint64 lockedAt;
        uint64 unlockAt;
        uint256 amount;
        bool withdrawn;
    }

    Lock[] private _locks;
    mapping(address => uint256[]) private _byToken;
    mapping(address => uint256[]) private _byOwner;

    error ZeroAmount();
    error BadUnlock();
    error NothingReceived();
    error NoSuchLock();
    error NotOwner();
    error StillLocked();
    error AlreadyWithdrawn();

    event Locked(uint256 indexed id, address indexed token, address indexed owner, uint256 amount, uint64 unlockAt);
    event Extended(uint256 indexed id, uint64 unlockAt);
    event Withdrawn(uint256 indexed id, address indexed owner, uint256 amount);

    /// Locks `amount` of `token` from the caller (approve this contract first) until `unlockAt` (unix seconds).
    function lock(address token, uint256 amount, uint64 unlockAt) external nonReentrant returns (uint256 id) {
        if (amount == 0) revert ZeroAmount();
        if (unlockAt <= block.timestamp || unlockAt > block.timestamp + MAX_LOCK) revert BadUnlock();
        IERC20 t = IERC20(token);
        uint256 before = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = t.balanceOf(address(this)) - before;
        if (received == 0) revert NothingReceived();
        id = _locks.length;
        _locks.push(Lock({token: token, owner: msg.sender, lockedAt: uint64(block.timestamp), unlockAt: unlockAt, amount: received, withdrawn: false}));
        _byToken[token].push(id);
        _byOwner[msg.sender].push(id);
        emit Locked(id, token, msg.sender, received, unlockAt);
    }

    /// Moves a lock's unlock date later. Only its owner; never earlier; at most MAX_LOCK from now.
    function extend(uint256 id, uint64 unlockAt) external {
        Lock storage l = _owned(id);
        if (l.withdrawn) revert AlreadyWithdrawn();
        if (unlockAt <= l.unlockAt || unlockAt > block.timestamp + MAX_LOCK) revert BadUnlock();
        l.unlockAt = unlockAt;
        emit Extended(id, unlockAt);
    }

    /// Sends the whole locked amount to the lock's owner once the unlock date has passed. Only its owner.
    function withdraw(uint256 id) external nonReentrant {
        Lock storage l = _owned(id);
        if (l.withdrawn) revert AlreadyWithdrawn();
        if (block.timestamp < l.unlockAt) revert StillLocked();
        l.withdrawn = true;
        IERC20(l.token).safeTransfer(l.owner, l.amount);
        emit Withdrawn(id, l.owner, l.amount);
    }

    function lockCount() external view returns (uint256) {
        return _locks.length;
    }

    function lockInfo(uint256 id) external view returns (Lock memory) {
        if (id >= _locks.length) revert NoSuchLock();
        return _locks[id];
    }

    /// Every lock ever made for `token`, with its id (withdrawn ones included, marked `withdrawn`).
    function locksOfToken(address token) external view returns (uint256[] memory ids, Lock[] memory locks) {
        return _list(_byToken[token]);
    }

    /// Every lock `owner` has made, with its id.
    function locksOfOwner(address owner) external view returns (uint256[] memory ids, Lock[] memory locks) {
        return _list(_byOwner[owner]);
    }

    /// How much of `token` is still held here (locked and not yet withdrawn).
    function lockedAmount(address token) external view returns (uint256 total) {
        uint256[] storage ids = _byToken[token];
        for (uint256 i; i < ids.length; ++i) {
            Lock storage l = _locks[ids[i]];
            if (!l.withdrawn) total += l.amount;
        }
    }

    function _owned(uint256 id) private view returns (Lock storage l) {
        if (id >= _locks.length) revert NoSuchLock();
        l = _locks[id];
        if (l.owner != msg.sender) revert NotOwner();
    }

    function _list(uint256[] storage src) private view returns (uint256[] memory ids, Lock[] memory locks) {
        ids = src;
        locks = new Lock[](ids.length);
        for (uint256 i; i < ids.length; ++i) locks[i] = _locks[ids[i]];
    }
}
