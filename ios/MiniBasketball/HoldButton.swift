import SwiftUI

struct HoldButton: View {
    let title: String
    var accessibilityName: String? = nil
    var wide = false
    let onPress: (Bool) -> Void

    @State private var pressed = false

    var body: some View {
        Text(title)
            .font(.headline)
            .foregroundStyle(CourtTheme.ink)
            .frame(maxWidth: wide ? .infinity : nil)
            .frame(width: wide ? nil : 72, height: 48)
            .background(pressed ? CourtTheme.accent.opacity(0.85) : CourtTheme.panel)
            .overlay(
                RoundedRectangle(cornerRadius: 10)
                    .stroke(CourtTheme.accent.opacity(0.7), lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { _ in
                        if !pressed {
                            pressed = true
                            onPress(true)
                        }
                    }
                    .onEnded { _ in
                        pressed = false
                        onPress(false)
                    }
            )
            .accessibilityLabel(accessibilityName ?? title)
            .accessibilityAddTraits(.isButton)
    }
}
