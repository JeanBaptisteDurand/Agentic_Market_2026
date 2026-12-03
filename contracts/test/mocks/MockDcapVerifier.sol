// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IAutomataDcapAttestation} from "../../src/interfaces/IAutomataDcapAttestation.sol";

/// @notice Stands for Automata's DCAP verifier: returns the (success, output) a test set for a quote.
contract MockDcapVerifier is IAutomataDcapAttestation {
    struct Result {
        bool set;
        bool success;
        bytes output;
    }

    mapping(bytes32 quoteHash => Result) private _results;

    function setResult(bytes calldata quote, bool success, bytes calldata output) external {
        _results[keccak256(quote)] = Result(true, success, output);
    }

    function verifyAndAttestOnChain(bytes calldata rawQuote) external payable returns (bool, bytes memory) {
        Result storage r = _results[keccak256(rawQuote)];
        if (!r.set) return (false, bytes("Unsupported quote version"));
        return (r.success, r.output);
    }
}
