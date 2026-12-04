// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "./AgentVault.sol";
import {IEnclaveRegistry} from "./interfaces/IEnclaveRegistry.sol";

/// @title AgentVaultFactory
/// @notice Creates one `AgentVault` per launch, owned by the caller, before the agent is born (spec S6 § 4,
/// step 2 of `fleet_launch`). The vault must exist first: the birth certificate cites it.
/// @dev On Hedera, the owner then calls `vault.associateTokens()` once (HTS association, Hedera only), and
/// gives the vault one HIP-336 allowance per token. Anyone can create a vault, but only for themselves.
contract AgentVaultFactory {
    IEnclaveRegistry public immutable registry;

    /// @notice True for every vault this factory created (the indexer can check where a vault comes from).
    mapping(address vault => bool) public isVault;
    mapping(address owner => address[]) private _vaultsOf;

    event VaultCreated(address indexed owner, address indexed vault, bytes32 rulesHash);

    constructor(IEnclaveRegistry registry_) {
        require(address(registry_) != address(0), "AgentVaultFactory: zero registry");
        registry = registry_;
    }

    /// @notice Creates a vault owned by the caller, with these rules.
    function createVault(AgentVault.Config calldata cfg) external returns (address vault) {
        AgentVault created = new AgentVault(msg.sender, registry);
        created.initialize(cfg);
        vault = address(created);
        isVault[vault] = true;
        _vaultsOf[msg.sender].push(vault);
        emit VaultCreated(msg.sender, vault, cfg.rulesHash);
    }

    function vaultsOf(address owner) external view returns (address[] memory) {
        return _vaultsOf[owner];
    }
}
