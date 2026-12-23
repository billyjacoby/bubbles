import QtQuick
import Quickshell.Io

Item {
  id: root
  width: 0
  height: 0
  visible: false

  property var shell: null
  property var manifest: null
  property var pluginRegistry: null
  property var barWidgetRegistry: null
  property string omarchyPath: ""

  property string status: "Connecting"
  readonly property bool running: listener.running
  readonly property string pluginDirectory:
    decodeURIComponent(Qt.resolvedUrl(".").toString().replace(/^file:\/\//, ""))
  readonly property string listenCommand: pluginDirectory + "bin/listen"

  function start() {
    restartTimer.stop()
    if (!listener.running) listener.running = true
  }

  function restart() {
    status = "Connecting"
    if (listener.running) {
      restartAfterStop = true
      listener.running = false
    } else {
      start()
    }
  }

  property bool restartAfterStop: false

  Process {
    id: listener
    command: [root.listenCommand]

    stdout: SplitParser {
      onRead: function(line) {
        if (line === "Connected" || line === "Disconnected" || line === "Setup required")
          root.status = line
        if (line === "Connected") restartTimer.interval = 5000
      }
    }

    stderr: SplitParser {
      onRead: function(line) {
        if (line.trim() !== "") console.warn("bubbles", line.trim())
      }
    }

    onExited: function(exitCode) {
      if (root.restartAfterStop || exitCode === 0) {
        root.status = "Connecting"
        restartTimer.interval = 5000
        root.restartAfterStop = false
        Qt.callLater(root.start)
      } else {
        root.status = "Retrying"
        restartTimer.restart()
      }
    }
  }

  Timer {
    id: restartTimer
    interval: 5000
    repeat: false
    onTriggered: {
      interval = Math.min(interval * 2, 60000)
      root.start()
    }
  }

  Component.onCompleted: start()
}
