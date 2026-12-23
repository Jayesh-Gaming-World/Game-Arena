import Foundation

public enum GamePhase: String, Equatable, Sendable {
    case menu
    case playing
    case over
}

public struct GameInput: Equatable, Sendable {
    public var left: Bool
    public var right: Bool
    public var jump: Bool
    public var shoot: Bool

    public init(left: Bool = false, right: Bool = false, jump: Bool = false, shoot: Bool = false) {
        self.left = left
        self.right = right
        self.jump = jump
        self.shoot = shoot
    }
}

public struct GameResult: Equatable, Sendable {
    public var score: Int
    public var shotsMade: Int
    public var shotsTaken: Int

    public init(score: Int, shotsMade: Int, shotsTaken: Int) {
        self.score = score
        self.shotsMade = shotsMade
        self.shotsTaken = shotsTaken
    }
}

public struct CourtSnapshot: Equatable, Sendable {
    public var phase: GamePhase
    public var timeLeft: Double
    public var score: Int
    public var shotsMade: Int
    public var shotsTaken: Int
    public var message: String
    public var showMessage: Bool
    public var charging: Bool
    public var charge: Double
    public var hoopFlash: Bool
    public var playerX: Double
    public var playerY: Double
    public var facing: Double
    public var ballX: Double
    public var ballY: Double
}

public final class MiniGameEngine: @unchecked Sendable {
    public static let worldWidth = 960.0
    public static let worldHeight = 540.0
    public static let ground = 468.0
    public static let gravity = 1650.0
    public static let hoopX = 812.0
    public static let hoopY = 214.0
    public static let hoopRim = 28.0
    public static let threeLine = 430.0
    public static let gameLength = 60.0

    public private(set) var phase: GamePhase = .menu
    public private(set) var timeLeft = MiniGameEngine.gameLength
    public private(set) var score = 0
    public private(set) var shotsMade = 0
    public private(set) var shotsTaken = 0
    public private(set) var message = ""
    public private(set) var messageTimer = 0.0
    public private(set) var hoopFlash = 0.0
    public private(set) var charge = 0.0
    public private(set) var charging = false

    public var input = GameInput()

    private var playerX = 180.0
    private var playerY = MiniGameEngine.ground
    private var playerVy = 0.0
    private var facing = 1.0
    private var onGround = true
    private var holding = true

    private var ballX = 196.0
    private var ballY = MiniGameEngine.ground - 28.0
    private var ballVx = 0.0
    private var ballVy = 0.0
    private var ballLive = false
    private var ballScored = false
    private var resetAt = 0.0

    public init() {}

    public var snapshot: CourtSnapshot {
        CourtSnapshot(
            phase: phase,
            timeLeft: timeLeft,
            score: score,
            shotsMade: shotsMade,
            shotsTaken: shotsTaken,
            message: message,
            showMessage: messageTimer > 0,
            charging: charging,
            charge: charge,
            hoopFlash: hoopFlash > 0,
            playerX: playerX,
            playerY: playerY,
            facing: facing,
            ballX: ballX,
            ballY: ballY
        )
    }

    public var result: GameResult {
        GameResult(score: score, shotsMade: shotsMade, shotsTaken: shotsTaken)
    }

    public func startGame() {
        phase = .playing
        timeLeft = Self.gameLength
        score = 0
        shotsMade = 0
        shotsTaken = 0
        message = ""
        messageTimer = 0
        hoopFlash = 0
        playerX = 180
        playerY = Self.ground
        playerVy = 0
        facing = 1
        onGround = true
        holding = true
        charging = false
        charge = 0
        resetAt = 0
        resetBall()
    }

    @discardableResult
    public func update(dt: Double, nowMs: Double) -> GameResult? {
        guard phase == .playing else { return nil }

        timeLeft -= dt
        if timeLeft <= 0 {
            timeLeft = 0
            phase = .over
            charging = false
            charge = 0
            return result
        }

        if messageTimer > 0 { messageTimer -= dt }
        if hoopFlash > 0 { hoopFlash -= dt }

        let move = (input.right ? 1.0 : 0.0) - (input.left ? 1.0 : 0.0)
        if move != 0 { facing = move }
        if input.jump && onGround {
            playerVy = -620
            onGround = false
        }

        playerVy += Self.gravity * dt
        playerX = clamp(playerX + move * 280 * dt, 48, Self.worldWidth - 80)
        playerY += playerVy * dt
        if playerY >= Self.ground {
            playerY = Self.ground
            playerVy = 0
            onGround = true
        }

        if input.shoot && holding {
            charging = true
            charge = (sin(nowMs / 180.0) + 1.0) / 2.0
        } else if charging {
            releaseShot()
        }

        if holding {
            ballX = playerX + facing * 16
            ballY = playerY - 28 + sin(nowMs / 120.0) * 3
        } else if ballLive {
            let previousY = ballY
            ballVy += Self.gravity * dt
            ballX += ballVx * dt
            ballY += ballVy * dt

            let rimLeft = Self.hoopX - Self.hoopRim
            let rimRight = Self.hoopX + Self.hoopRim
            if !ballScored,
               ballVy > 0,
               previousY < Self.hoopY,
               ballY >= Self.hoopY,
               ballX > rimLeft + 6,
               ballX < rimRight - 6
            {
                ballScored = true
                let points = playerX < Self.threeLine ? 3 : 2
                score += points
                shotsMade += 1
                hoopFlash = 0.45
                message = points == 3 ? "Three!" : "Bucket!"
                messageTimer = 0.8
            }

            let hitLeft = hypot(ballX - rimLeft, ballY - Self.hoopY) < 12
            let hitRight = hypot(ballX - rimRight, ballY - Self.hoopY) < 12
            if (hitLeft || hitRight) && !ballScored {
                ballVy = -abs(ballVy) * 0.45
                ballVx *= -0.35
            }

            if ballX > Self.hoopX + 18, ballX < Self.hoopX + 34, ballY < Self.hoopY + 70, ballY > Self.hoopY - 80 {
                ballVx = -abs(ballVx) * 0.55
            }

            if ballY > Self.ground - 10 {
                ballY = Self.ground - 10
                ballVy *= -0.45
                ballVx *= 0.72
                if abs(ballVy) < 80 {
                    ballLive = false
                    resetAt = nowMs + 280
                }
            }

            if ballX < -20 || ballX > Self.worldWidth + 20 {
                ballLive = false
                resetBall()
            }
        } else if resetAt != 0, nowMs >= resetAt, !holding {
            resetBall()
            resetAt = 0
        }

        return nil
    }

    private func releaseShot() {
        guard holding, !ballLive, phase == .playing else {
            charging = false
            return
        }
        let power = clamp(charge, 0.18, 1)
        let dx = Self.hoopX - (playerX + 10)
        let distance = abs(dx)
        let ideal = clamp(0.38 + distance / 1400, 0.42, 0.92)
        let error = power - ideal
        let flight = 0.72 + distance / 900
        ballX = playerX + facing * 18
        ballY = playerY - 46
        ballVx = dx / flight + error * 90
        ballVy = (Self.hoopY - ballY) / flight - 0.5 * Self.gravity * flight + error * 40
        ballLive = true
        ballScored = false
        holding = false
        shotsTaken += 1
        charging = false
        charge = 0
    }

    private func resetBall() {
        ballX = playerX + facing * 16
        ballY = playerY - 28
        ballVx = 0
        ballVy = 0
        ballLive = false
        ballScored = false
        holding = true
    }

    private func clamp(_ value: Double, _ minValue: Double, _ maxValue: Double) -> Double {
        max(minValue, min(maxValue, value))
    }
}
