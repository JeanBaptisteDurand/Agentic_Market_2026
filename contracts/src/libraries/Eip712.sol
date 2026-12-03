// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {Brand} from "./Brand.sol";

/// @title Eip712
/// @notice The EIP-712 domain shared by the enclave kit, the verifier, the fleet host and our contracts:
/// `EIP712Domain(string name,string version,uint256 chainId)` with `name = Brand.NAME`, `version = "1"`,
/// and the chain id (296 on Hedera testnet).
/// @dev There is no `verifyingContract`: one signature format is checked by several contracts (spec S2 § 1).
/// What each signature is about is carried by its own type hash.
library Eip712 {
    bytes32 internal constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId)");
    bytes32 internal constant VERSION_HASH = keccak256("1");

    function domainSeparator() internal view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256(bytes(Brand.NAME)), VERSION_HASH, block.chainid));
    }

    function hashTypedData(bytes32 structHash) internal view returns (bytes32) {
        return MessageHashUtils.toTypedDataHash(domainSeparator(), structHash);
    }

    /// @notice Recovers the signer of a typed-data struct.
    /// @return signer the signer, or `address(0)` when the signature is malformed or malleable
    /// @return digest the EIP-712 digest that was signed
    function recover(bytes32 structHash, bytes memory signature) internal view returns (address signer, bytes32 digest) {
        digest = hashTypedData(structHash);
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        signer = err == ECDSA.RecoverError.NoError ? recovered : address(0);
    }
}
