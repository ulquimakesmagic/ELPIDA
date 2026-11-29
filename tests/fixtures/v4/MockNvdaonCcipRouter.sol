// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {NvdaonCcip, INvdaonCcipReceiver, INvdaonCcipRouter} from "../../../contracts/evm/v2/ElpidaNvdaonUsdRelay.sol";

contract MockNvdaonCcipRouter is INvdaonCcipRouter {
    uint256 public constant FEE = 1e14;

    event Sent(uint64 selector, address sender, bytes receiver, bytes data);

    function isChainSupported(uint64 selector) external pure returns (bool) {
        return selector == 999;
    }

    function getFee(uint64, NvdaonCcip.Outbound calldata) external pure returns (uint256) {
        return FEE;
    }

    function ccipSend(uint64 selector, NvdaonCcip.Outbound calldata message) external payable returns (bytes32) {
        require(msg.value == FEE && message.tokenAmounts.length == 0 && message.feeToken == address(0), "fee or assets");
        emit Sent(selector, msg.sender, message.receiver, message.data);
        return keccak256(message.data);
    }

    function deliver(address to, NvdaonCcip.Inbound calldata message) external {
        INvdaonCcipReceiver(to).ccipReceive(message);
    }
}
