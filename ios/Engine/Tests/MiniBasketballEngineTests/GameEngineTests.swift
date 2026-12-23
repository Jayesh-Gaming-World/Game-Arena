import XCTest
@testable import MiniBasketballEngine

final class GameEngineTests: XCTestCase {
    func testSanitizedNameFiltersAndDefaults() {
        XCTAssertEqual(PlayerProfile.sanitizedName("  Jayesh  "), "Jayesh")
        XCTAssertEqual(PlayerProfile.sanitizedName("<script>"), "script")
        XCTAssertEqual(PlayerProfile.sanitizedName(""), "Player")
        XCTAssertEqual(PlayerProfile.sanitizedName(String(repeating: "A", count: 40)).count, 24)
    }

    func testNormalizedAPIBase() {
        XCTAssertEqual(PlayerProfile.normalizedAPIBase(" http://127.0.0.1:8000/ "), "http://127.0.0.1:8000")
        XCTAssertEqual(PlayerProfile.normalizedAPIBase("  "), PlayerProfile.defaultAPIBase)
    }

    func testStartGameResetsCourt() {
        let engine = MiniGameEngine()
        engine.startGame()
        XCTAssertEqual(engine.phase, .playing)
        XCTAssertEqual(engine.timeLeft, 60)
        XCTAssertEqual(engine.score, 0)
        XCTAssertEqual(engine.shotsTaken, 0)
        XCTAssertEqual(engine.snapshot.playerX, 180)
    }

    func testMoveAndJump() {
        let engine = MiniGameEngine()
        engine.startGame()
        engine.input.right = true
        _ = engine.update(dt: 0.1, nowMs: 100)
        XCTAssertGreaterThan(engine.snapshot.playerX, 180)
        XCTAssertEqual(engine.snapshot.facing, 1)

        engine.input.right = false
        engine.input.jump = true
        _ = engine.update(dt: 0.016, nowMs: 120)
        XCTAssertLessThan(engine.snapshot.playerY, MiniGameEngine.ground)
    }

    func testShotIncrementsAttempts() {
        let engine = MiniGameEngine()
        engine.startGame()
        engine.input.shoot = true
        _ = engine.update(dt: 0.016, nowMs: 200)
        XCTAssertTrue(engine.charging)
        engine.input.shoot = false
        _ = engine.update(dt: 0.016, nowMs: 220)
        XCTAssertEqual(engine.shotsTaken, 1)
        XCTAssertFalse(engine.charging)
    }

    func testTimerEndsGame() {
        let engine = MiniGameEngine()
        engine.startGame()
        let finished = engine.update(dt: 60.1, nowMs: 1000)
        XCTAssertEqual(engine.phase, .over)
        XCTAssertEqual(engine.timeLeft, 0)
        XCTAssertEqual(finished, engine.result)
    }

    func testThreePointMakeFromStartingSpot() {
        let engine = MiniGameEngine()
        engine.startGame()
        XCTAssertLessThan(engine.snapshot.playerX, MiniGameEngine.threeLine)

        var now = 0.0
        engine.input.shoot = true
        // Charge until the oscillating meter is near a full-power three.
        for _ in 0..<80 {
            now += 16
            _ = engine.update(dt: 0.016, nowMs: now)
            if engine.charge > 0.8 {
                break
            }
        }
        engine.input.shoot = false
        _ = engine.update(dt: 0.016, nowMs: now + 16)
        XCTAssertEqual(engine.shotsTaken, 1)

        var scored = false
        for _ in 0..<180 {
            now += 16
            _ = engine.update(dt: 0.016, nowMs: now)
            if engine.shotsMade > 0 {
                scored = true
                break
            }
        }
        XCTAssertTrue(scored, "A near-ideal charged shot from the starting spot should score")
        XCTAssertEqual(engine.score, 3)
    }

    func testTwoPointMakeAfterCrossingArc() {
        let engine = MiniGameEngine()
        engine.startGame()
        engine.input.right = true
        var now = 0.0
        while engine.snapshot.playerX < MiniGameEngine.threeLine + 20 {
            now += 16
            _ = engine.update(dt: 0.016, nowMs: now)
        }
        engine.input.right = false

        engine.input.shoot = true
        for _ in 0..<80 {
            now += 16
            _ = engine.update(dt: 0.016, nowMs: now)
            if engine.charge > 0.55 {
                break
            }
        }
        engine.input.shoot = false
        _ = engine.update(dt: 0.016, nowMs: now + 16)

        var scored = false
        for _ in 0..<180 {
            now += 16
            _ = engine.update(dt: 0.016, nowMs: now)
            if engine.shotsMade > 0 {
                scored = true
                break
            }
        }
        XCTAssertTrue(scored, "A charged shot inside the arc should score")
        XCTAssertEqual(engine.score, 2)
    }
}
