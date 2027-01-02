// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// Test stand-in for X Layer's ML-DSA-65 precompile, which a local chain does not have. It checks no lattice maths.
/// Input is pk (1952) || signature (3309) || digest (32). It answers 1 only when the signature starts with
/// keccak256(pk || digest), so, as with the real scheme, one signature fits one key and one digest.
contract MockMlDsa {
    fallback(bytes calldata input) external returns (bytes memory) {
        if (input.length != 5293) return "";
        bytes32 expected = keccak256(abi.encodePacked(input[:1952], input[5261:]));
        return abi.encode(bytes32(input[1952:1984]) == expected);
    }
}
