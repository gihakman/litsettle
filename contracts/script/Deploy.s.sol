// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {LitSettleEscrow} from "../src/LitSettleEscrow.sol";

/// Deploy to LiteForge (chain ID 4441):
///   PRIVATE_KEY must come from the environment — never written to any file:
///   PRIVATE_KEY=0x... forge script script/Deploy.s.sol \
///     --rpc-url liteforge --broadcast
/// Then verify on the blockscout explorer:
///   forge verify-contract <addr> src/LitSettleEscrow.sol:LitSettleEscrow \
///     --chain-id 4441 --verifier blockscout \
///     --verifier-url https://liteforge.explorer.caldera.xyz/api/
contract DeployLitSettleEscrow is Script {
    function run() external {
        uint256 key = vm.envUint("PRIVATE_KEY");
        require(block.chainid == 4441, "not liteforge (chain id 4441)");
        vm.startBroadcast(key);
        LitSettleEscrow escrow = new LitSettleEscrow();
        vm.stopBroadcast();
        console.log("LitSettleEscrow:", address(escrow));
        console.log("deployer:", vm.addr(key));
    }
}
