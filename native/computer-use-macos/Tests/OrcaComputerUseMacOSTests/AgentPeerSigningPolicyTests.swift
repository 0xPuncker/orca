@testable import OrcaComputerUseMacOSCore
import XCTest

final class AgentPeerSigningPolicyTests: XCTestCase {
    func testTrustedOrcaApplicationMatchesExactForkDevBundleId() {
        let trusted = [
            "io.github.0xpuncker.orcadev",
            "com.stablyai.orca",
            "com.stablyai.orca.dev",
            "com.stablyai.orca.dev.wt",
            "com.github.Electron",
        ]
        for bundleId in trusted {
            XCTAssertTrue(TrustedOrcaApplication.isTrusted(bundleId: bundleId), bundleId)
        }

        let rejected = [
            "io.github.0xpuncker.orcadev.evil",
            "io.github.0xpuncker.orcadev2",
            "io.github.0xpuncker.orca",
            "io.github.0xpuncker.orcadevx",
            "IO.GITHUB.0XPUNCKER.ORCADEV",
            "io.github.0xpuncker.orcadev.",
            "io.github.0xpuncker",
            "com.stablyai.orca.devx",
            "com.stablyai.orca2",
            "",
        ]
        for bundleId in rejected {
            XCTAssertFalse(TrustedOrcaApplication.isTrusted(bundleId: bundleId), bundleId)
        }
    }

    func testReleaseSignedHelperRequiresItsOwnTeam() {
        XCTAssertEqual(
            AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
                helperTeamIdentifier: "6CX3WHS9HZ",
                helperHasHardenedRuntime: true
            ),
            "6CX3WHS9HZ"
        )
    }

    func testDevHelperSignedWithALocalIdentityKeepsBundleIdMatching() {
        // Why: `pnpm dev` signs the helper with a local identity but runs an ad-hoc Electron peer.
        XCTAssertNil(
            AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
                helperTeamIdentifier: "69CPZ5VT3L",
                helperHasHardenedRuntime: false
            )
        )
    }

    func testAdHocHelperKeepsBundleIdMatching() {
        XCTAssertNil(
            AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
                helperTeamIdentifier: nil,
                helperHasHardenedRuntime: false
            )
        )
        XCTAssertNil(
            AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
                helperTeamIdentifier: "",
                helperHasHardenedRuntime: true
            )
        )
    }
}
