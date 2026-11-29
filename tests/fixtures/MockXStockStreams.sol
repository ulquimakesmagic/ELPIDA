// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract MockXStockStreamsVerifier {
    bytes32 private reportHash;
    bytes private decodedReport;

    function setReport(bytes calldata signedReport, bytes calldata decodedReport_) external {
        reportHash = keccak256(signedReport);
        decodedReport = decodedReport_;
    }

    function verify(bytes calldata signedReport, bytes calldata) external view returns (bytes memory) {
        require(keccak256(signedReport) == reportHash, "unverified report");
        return decodedReport;
    }
}

contract MockXStockWrapper {
    uint8 public constant decimals = 18;
    address public immutable asset;
    uint256 public immutable getCurrentMultiplier;
    uint256 public immutable ratio;

    constructor(address asset_, uint256 multiplier_, uint256 ratio_) {
        asset = asset_;
        getCurrentMultiplier = multiplier_;
        ratio = ratio_;
    }

    function convertToAssets(uint256 shares) external view returns (uint256) {
        return shares * ratio / 1 ether;
    }
}
