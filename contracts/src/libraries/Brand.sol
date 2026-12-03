// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Brand
/// @notice The working product name. It is the EIP-712 domain name of every signature our contracts check
/// (machine receipts, verifier admissions, birth certificates).
/// @dev Keep it equal to `BRAND.name` in `packages/sdk/src/brand.ts`. A new name changes every signature
/// domain, so the contracts must be redeployed with it.
library Brand {
    string internal constant NAME = "sealcell";
}
