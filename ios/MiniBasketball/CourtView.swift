import MiniBasketballEngine
import SwiftUI

struct CourtView: View {
    let snapshot: CourtSnapshot

    var body: some View {
        Canvas { context, size in
            let scaleX = size.width / MiniGameEngine.worldWidth
            let scaleY = size.height / MiniGameEngine.worldHeight
            context.scaleBy(x: scaleX, y: scaleY)
            drawCourt(in: &context)
            drawPlayer(in: &context)
            drawBall(in: &context)
            drawHUD(in: &context)
        }
        .background(CourtTheme.floor)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .accessibilityLabel("Mini-Basketball court")
    }

    private func drawCourt(in context: inout GraphicsContext) {
        let world = CGRect(x: 0, y: 0, width: MiniGameEngine.worldWidth, height: MiniGameEngine.worldHeight)
        context.fill(Path(world), with: .color(CourtTheme.floor))

        var stripe = 0.0
        while stripe < MiniGameEngine.worldWidth {
            context.fill(
                Path(CGRect(x: stripe, y: 0, width: 24, height: MiniGameEngine.worldHeight)),
                with: .color(CourtTheme.floorStripe)
            )
            stripe += 48
        }

        context.fill(
            Path(CGRect(x: 0, y: MiniGameEngine.ground + 18, width: MiniGameEngine.worldWidth, height: MiniGameEngine.worldHeight - MiniGameEngine.ground)),
            with: .color(Color(red: 0.722, green: 0.416, blue: 0.196))
        )

        var bounds = Path()
        bounds.addRect(CGRect(x: 36, y: 70, width: MiniGameEngine.worldWidth - 72, height: MiniGameEngine.ground - 40))
        context.stroke(bounds, with: .color(CourtTheme.line), lineWidth: 4)

        var center = Path()
        center.addArc(
            center: CGPoint(x: MiniGameEngine.worldWidth / 2, y: MiniGameEngine.ground - 10),
            radius: 70,
            startAngle: .degrees(180),
            endAngle: .degrees(0),
            clockwise: false
        )
        context.stroke(center, with: .color(CourtTheme.line), lineWidth: 4)

        var arc = Path()
        arc.addArc(
            center: CGPoint(x: MiniGameEngine.hoopX - 10, y: MiniGameEngine.ground - 8),
            radius: 250,
            startAngle: .degrees(189),
            endAngle: .degrees(310),
            clockwise: false
        )
        context.stroke(arc, with: .color(CourtTheme.three), lineWidth: 4)

        context.fill(
            Path(CGRect(x: MiniGameEngine.hoopX + 26, y: MiniGameEngine.hoopY - 78, width: 10, height: 96)),
            with: .color(Color(red: 0.957, green: 0.937, blue: 0.910))
        )
        context.fill(
            Path(CGRect(x: MiniGameEngine.hoopX + 8, y: MiniGameEngine.hoopY - 62, width: 28, height: 46)),
            with: .color(Color(red: 0.851, green: 0.827, blue: 0.796))
        )

        var rim = Path()
        rim.move(to: CGPoint(x: MiniGameEngine.hoopX - MiniGameEngine.hoopRim, y: MiniGameEngine.hoopY))
        rim.addLine(to: CGPoint(x: MiniGameEngine.hoopX + MiniGameEngine.hoopRim, y: MiniGameEngine.hoopY))
        context.stroke(
            rim,
            with: .color(snapshot.hoopFlash ? Color(red: 1, green: 0.878, blue: 0.541) : Color(red: 0.886, green: 0.345, blue: 0.133)),
            lineWidth: 5
        )

        for index in 0..<5 {
            var net = Path()
            let x = MiniGameEngine.hoopX - 18 + Double(index) * 8
            net.move(to: CGPoint(x: x, y: MiniGameEngine.hoopY))
            net.addLine(to: CGPoint(x: x + 6, y: MiniGameEngine.hoopY + 28))
            context.stroke(net, with: .color(.white), lineWidth: 2)
        }
    }

    private func drawPlayer(in context: inout GraphicsContext) {
        let x = snapshot.playerX
        let y = snapshot.playerY
        context.fill(
            Path(CGRect(x: x - 14, y: y - 46, width: 28, height: 30)),
            with: .color(Color(red: 0.122, green: 0.306, blue: 0.475))
        )
        context.fill(
            Path(ellipseIn: CGRect(x: x - 12, y: y - 68, width: 24, height: 24)),
            with: .color(Color(red: 0.941, green: 0.780, blue: 0.627))
        )
        context.fill(
            Path(CGRect(x: x - 12, y: y - 16, width: 10, height: 16)),
            with: .color(Color(red: 0.086, green: 0.196, blue: 0.310))
        )
        context.fill(
            Path(CGRect(x: x + 2, y: y - 16, width: 10, height: 16)),
            with: .color(Color(red: 0.086, green: 0.196, blue: 0.310))
        )
        let armWidth = snapshot.facing * 16
        context.fill(
            Path(CGRect(x: x + snapshot.facing * 10, y: y - 40, width: armWidth, height: 7)),
            with: .color(Color(red: 0.941, green: 0.780, blue: 0.627))
        )
    }

    private func drawBall(in context: inout GraphicsContext) {
        let ball = CGRect(x: snapshot.ballX - 10, y: snapshot.ballY - 10, width: 20, height: 20)
        context.fill(Path(ellipseIn: ball), with: .color(CourtTheme.accent))
        context.stroke(Path(ellipseIn: ball), with: .color(Color(red: 0.478, green: 0.204, blue: 0.063)), lineWidth: 1.5)
    }

    private func drawHUD(in context: inout GraphicsContext) {
        context.fill(
            Path(roundedRect: CGRect(x: 24, y: 18, width: 250, height: 64), cornerRadius: 8),
            with: .color(Color(red: 0.106, green: 0.071, blue: 0.047).opacity(0.72))
        )
        context.draw(
            Text("Score \(snapshot.score)").font(.system(size: 22, weight: .bold)).foregroundColor(CourtTheme.ink),
            at: CGPoint(x: 40, y: 46),
            anchor: .leading
        )
        context.draw(
            Text("Time \(Int(ceil(snapshot.timeLeft)))s").font(.system(size: 16)).foregroundColor(CourtTheme.ink),
            at: CGPoint(x: 40, y: 70),
            anchor: .leading
        )

        if snapshot.charging {
            context.fill(Path(CGRect(x: 360, y: 24, width: 240, height: 22)), with: .color(Color.black.opacity(0.45)))
            context.fill(Path(CGRect(x: 360, y: 24, width: 240 * snapshot.charge, height: 22)), with: .color(CourtTheme.good))
            context.stroke(Path(CGRect(x: 360, y: 24, width: 240, height: 22)), with: .color(CourtTheme.ink), lineWidth: 1)
        }

        if snapshot.showMessage {
            context.draw(
                Text(snapshot.message).font(.system(size: 36, weight: .bold)).foregroundColor(Color(red: 1, green: 0.957, blue: 0.839)),
                at: CGPoint(x: 400, y: 140),
                anchor: .leading
            )
        }

        if snapshot.phase == .menu {
            context.draw(
                Text("Press Start to play").font(.system(size: 32, weight: .semibold)).foregroundColor(CourtTheme.ink),
                at: CGPoint(x: MiniGameEngine.worldWidth / 2, y: 270),
                anchor: .center
            )
        }

        if snapshot.phase == .over {
            context.draw(
                Text("Final score \(snapshot.score)").font(.system(size: 36, weight: .bold)).foregroundColor(CourtTheme.ink),
                at: CGPoint(x: MiniGameEngine.worldWidth / 2, y: 250),
                anchor: .center
            )
            context.draw(
                Text("\(snapshot.shotsMade)/\(snapshot.shotsTaken) made").font(.system(size: 20)).foregroundColor(CourtTheme.muted),
                at: CGPoint(x: MiniGameEngine.worldWidth / 2, y: 286),
                anchor: .center
            )
        }
    }
}
