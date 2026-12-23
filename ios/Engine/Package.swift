// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MiniBasketballEngine",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(name: "MiniBasketballEngine", targets: ["MiniBasketballEngine"]),
    ],
    targets: [
        .target(name: "MiniBasketballEngine"),
        .testTarget(
            name: "MiniBasketballEngineTests",
            dependencies: ["MiniBasketballEngine"]
        ),
    ]
)
