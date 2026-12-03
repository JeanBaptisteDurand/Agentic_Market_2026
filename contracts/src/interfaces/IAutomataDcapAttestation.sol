// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title IAutomataDcapAttestation
/// @notice The entry point of Automata's on-chain DCAP verifier (automata-dcap-attestation v1.2.0,
/// `AutomataDcapAttestationFee`), deployed on Hedera testnet by the platform at test S2.
/// @dev On success, `output` is the serialized verified output read by `DcapOutput`. On failure,
/// `success` is false and `output` is a UTF-8 reason. The function is payable (an optional fee set by the
/// verifier's owner); we deploy it with no fee and call it without value.
interface IAutomataDcapAttestation {
    function verifyAndAttestOnChain(bytes calldata rawQuote) external payable returns (bool success, bytes memory output);
}
