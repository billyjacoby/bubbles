import QtQuick
import Quickshell
import qs.Ui

BarWidget {
  id: root
  moduleName: "billyjacoby.bubbles"

  readonly property var bubblesService: {
    const host = bar ? bar.shell : null
    return host && typeof host.serviceFor === "function" ? host.serviceFor(moduleName) : null
  }
  readonly property string status: bubblesService ? bubblesService.status : "Connecting"
  readonly property string pluginDirectory:
    decodeURIComponent(Qt.resolvedUrl(".").toString().replace(/^file:\/\//, ""))

  implicitWidth: vertical ? barSize : button.implicitWidth
  implicitHeight: vertical ? button.implicitHeight : barSize

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: "\uf075"
    opacity: root.status === "Connected" ? 1 : 0.65
    tooltipText: {
      switch (root.status) {
        case "Setup required": return "Bubbles · click to set up BlueBubbles"
        case "Connected": return "Bubbles · messages live"
        case "Retrying": return "Bubbles · sync failed · right-click to retry"
        case "Disconnected": return "Bubbles · reconnecting · right-click to retry"
        default: return "Bubbles · connecting"
      }
    }

    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) {
        if (root.bubblesService) root.bubblesService.restart()
      } else {
        Quickshell.execDetached([root.pluginDirectory + "bin/open"])
      }
    }
  }
}
