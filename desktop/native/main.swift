import AppKit

let assistant = Assistant()
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
assistant.trackApplication()
let observer = NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
) { _ in assistant.trackApplication() }
DispatchQueue.global().async {
    while let line = readLine() {
        guard let data = line.data(using: .utf8), let input = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        DispatchQueue.main.async { assistant.handle(input) }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}
let timer = Timer.scheduledTimer(withTimeInterval: 0.8, repeats: true) { _ in assistant.monitor() }
app.run()
