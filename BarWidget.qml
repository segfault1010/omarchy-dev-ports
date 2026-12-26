import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "PortsModel.js" as PortsModel

BarWidget {
  id: root
  moduleName: "dharmendra.dev-ports"
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  readonly property string ctlScriptPath: decodeURIComponent(String(Qt.resolvedUrl("port-ctl.py")).replace(/^file:\/\//, ""))

  property bool popupOpen: false
  property bool showAllPorts: false
  property string filterQuery: ""
  property var ports: []
  property bool scanning: false
  property string scanError: ""
  property string statusMessage: ""
  property int confirmPid: 0
  property int confirmPort: 0
  property string confirmStartTime: ""
  property string confirmComm: ""

  readonly property int devCount: PortsModel.countDevPorts(root.ports)
  readonly property var visiblePorts: PortsModel.filterPorts(root.ports, root.filterQuery, root.showAllPorts)
  readonly property int displayCount: root.devCount

  function clearConfirm() {
    confirmPid = 0
    confirmPort = 0
    confirmStartTime = ""
    confirmComm = ""
    confirmResetTimer.stop()
  }

  function close() {
    popupOpen = false
    clearConfirm()
  }

  function setStatus(msg) {
    statusMessage = PortsModel.clampString(msg, 120)
    statusResetTimer.restart()
  }

  function refreshPorts() {
    if (scanProcess.running) return
    scanning = true
    scanError = ""
    scanProcess.buffer = ""
    scanProcess.command = ["python3", root.ctlScriptPath, "scan"]
    scanProcess.running = true
  }

  function reconcileConfirm(list) {
    if (root.confirmPid <= 0) return
    for (var i = 0; i < list.length; i++) {
      if (PortsModel.matchesConfirmIdentity(list[i], root.confirmPid, root.confirmPort, root.confirmStartTime, root.confirmComm)) {
        return
      }
    }
    clearConfirm()
  }

  function openUrl(url) {
    if (!url || url.indexOf("http://") !== 0) return
    actionProcess.command = ["xdg-open", url]
    actionProcess.running = true
    setStatus(strings.t("panel.status.opened").arg(url))
  }

  function copyAddress(value) {
    var v = String(value || "")
    if (!v) return
    copyProcess.command = ["wl-copy", "--", v]
    copyProcess.running = true
    setStatus(strings.t("panel.status.copied").arg(v))
  }

  function kindLabel(kind) {
    if (kind === "ai") return strings.t("panel.kind.ai")
    if (kind === "db") return strings.t("panel.kind.db")
    if (kind === "internal") return strings.t("panel.kind.internal")
    if (kind === "system") return strings.t("panel.kind.system")
    return strings.t("panel.kind.dev")
  }

  function requestStop(portItem) {
    if (!PortsModel.hasVerifiedIdentity(portItem)) return
    if (stopProcess.running) return

    if (PortsModel.matchesConfirmIdentity(portItem, root.confirmPid, root.confirmPort, root.confirmStartTime, root.confirmComm)) {
      var targetPid = portItem.pid
      var targetPort = portItem.port
      var targetStart = String(portItem.startTime)
      var targetComm = String(portItem.comm || "")
      clearConfirm()
      stopProcess.targetPid = targetPid
      stopProcess.targetPort = targetPort
      stopProcess.buffer = ""
      var args = ["python3", root.ctlScriptPath, "stop", String(targetPid), String(targetPort), targetStart]
      if (targetComm !== "") args.push(targetComm)
      stopProcess.command = args
      stopProcess.running = true
    } else {
      root.confirmPid = portItem.pid
      root.confirmPort = portItem.port
      root.confirmStartTime = String(portItem.startTime)
      root.confirmComm = String(portItem.comm || "")
      confirmResetTimer.restart()
    }
  }

  Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  component PlainText: Text {
    textFormat: Text.PlainText
    font.family: Style.font.family
    color: Commons.Color.popups.text
  }

  Component.onCompleted: {
    if (root.ports.length === 0) {
      refreshPorts()
    }
  }

  onPopupOpenChanged: {
    if (popupOpen) {
      refreshPorts()
    } else {
      clearConfirm()
    }
  }

  // Only poll while the popup is open — idle widget runs zero timers.
  Timer {
    id: liveRefreshTimer
    interval: 3000
    repeat: true
    running: root.popupOpen
    onTriggered: root.refreshPorts()
  }

  Timer {
    id: confirmResetTimer
    interval: 4000
    repeat: false
    running: false
    onTriggered: root.clearConfirm()
  }

  Timer {
    id: statusResetTimer
    interval: 2800
    repeat: false
    running: false
    onTriggered: root.statusMessage = ""
  }

  Timer {
    id: postKillRefreshTimer
    interval: 550
    repeat: false
    running: false
    onTriggered: root.refreshPorts()
  }

  Process {
    id: scanProcess
    property string buffer: ""
    stdout: SplitParser {
      splitMarker: ""
      onRead: function(chunk) {
        if (scanProcess.buffer.length < 131072) {
          scanProcess.buffer += chunk
        }
      }
    }
    onStarted: scanProcess.buffer = ""
    onExited: function(exitCode) {
      if (exitCode !== 0) {
        root.scanning = false
        root.scanError = strings.t("panel.status.error")
        return
      }
      var parsed = null
      try {
        parsed = JSON.parse(scanProcess.buffer)
      } catch (err) {
        root.scanning = false
        root.scanError = strings.t("panel.status.error")
        return
      }
      if (!parsed || parsed.ok !== true || !Array.isArray(parsed.entries)) {
        root.scanning = false
        root.scanError = strings.t("panel.status.error")
        return
      }
      var normalized = PortsModel.normalizeScannedEntries(parsed.entries)
      root.ports = normalized
      root.reconcileConfirm(normalized)
      root.scanning = false
    }
  }

  Process {
    id: actionProcess
  }

  Process {
    id: copyProcess
  }

  Process {
    id: stopProcess
    property string buffer: ""
    property int targetPid: 0
    property int targetPort: 0
    stdout: SplitParser {
      splitMarker: ""
      onRead: function(chunk) {
        if (stopProcess.buffer.length < 4096) {
          stopProcess.buffer += chunk
        }
      }
    }
    onStarted: stopProcess.buffer = ""
    onExited: function(exitCode) {
      var res = null
      try {
        res = JSON.parse(stopProcess.buffer)
      } catch (err) {
        res = null
      }
      var pidLabel = Commons.I18n.formatNumber(stopProcess.targetPid)
      var reason = res && typeof res.reason === "string" ? res.reason : ""
      if (exitCode === 0 && res && res.ok === true) {
        root.setStatus(strings.t("panel.status.stopped").arg(pidLabel))
      } else if (reason === "pid_reused") {
        root.setStatus(strings.t("panel.status.pidReused").arg(pidLabel))
      } else if (reason === "port_changed") {
        root.setStatus(strings.t("panel.status.portChanged").arg(pidLabel).arg(String(stopProcess.targetPort)))
      } else if (reason === "exited") {
        root.setStatus(strings.t("panel.status.alreadyExited").arg(pidLabel))
      } else if (reason === "permission_denied") {
        root.setStatus(strings.t("panel.status.stopDenied").arg(pidLabel))
      } else if (reason === "unsupported") {
        root.setStatus(strings.t("panel.status.stopUnsupported"))
      } else {
        root.setStatus(strings.t("panel.status.stopFailed").arg(pidLabel))
      }
      postKillRefreshTimer.restart()
    }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.displayCount > 0
      ? "\u{F0317} " + Commons.I18n.formatNumber(root.displayCount)
      : "\u{F0317}"
    tooltipText: PortsModel.stripMarkup(
      root.displayCount > 0
        ? strings.tn("widget.tooltip.active", root.displayCount).arg(Commons.I18n.formatNumber(root.displayCount))
        : strings.t("widget.tooltip.idle")
    )
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) {
        root.refreshPorts()
      } else {
        root.popupOpen = !root.popupOpen
      }
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(380))
    contentHeight: popup.fittedContentHeight(contentColumn.implicitHeight, Style.space(480))

    Column {
      id: contentColumn
      width: parent.width
      spacing: Style.space(10)

      // Header row
      Item {
        width: parent.width
        height: Math.max(titleRow.implicitHeight, headerActions.implicitHeight)

        Row {
          id: titleRow
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(8)

          PlainText {
            text: "\u{F0317}"
            font.pixelSize: Style.font.subtitle
            color: root.devCount > 0 ? Commons.Color.accent : Commons.Color.muted
            anchors.verticalCenter: parent.verticalCenter
          }

          Column {
            spacing: Style.space(1)
            PlainText {
              text: strings.t("panel.title")
              font.pixelSize: Style.font.subtitle
              font.bold: true
            }
            PlainText {
              text: strings.tn("panel.subtitle", root.visiblePorts.length)
                .arg(Commons.I18n.formatNumber(root.visiblePorts.length))
              font.pixelSize: Style.font.caption
              color: Commons.Color.muted
            }
          }
        }

        Row {
          id: headerActions
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(6)

          // Dev / All toggle pill
          Rectangle {
            id: scopePill
            height: Style.space(26)
            width: scopeLabel.implicitWidth + Style.space(16)
            radius: Style.cornerRadius
            color: root.showAllPorts ? Commons.Color.accent : Style.normalFill
            border.width: 1
            border.color: root.showAllPorts ? Commons.Color.accent : Style.normalBorderColor

            PlainText {
              id: scopeLabel
              anchors.centerIn: parent
              text: root.showAllPorts ? strings.t("panel.filter.all") : strings.t("panel.filter.dev")
              font.pixelSize: Style.font.caption
              font.bold: true
              color: root.showAllPorts ? Commons.Color.background : Commons.Color.popups.text
            }

            MouseArea {
              anchors.fill: parent
              cursorShape: Qt.PointingHandCursor
              onClicked: root.showAllPorts = !root.showAllPorts
            }
          }

          // Refresh button
          Rectangle {
            id: refreshBtn
            width: Style.space(26)
            height: Style.space(26)
            radius: Style.cornerRadius
            color: refreshHover.hovered ? Style.hoverFill : Style.normalFill
            border.width: 1
            border.color: refreshHover.hovered ? Style.hoverBorderColor : Style.normalBorderColor

            PlainText {
              id: refreshIcon
              anchors.centerIn: parent
              text: "\u{F0450}"
              font.pixelSize: Style.font.body
              color: root.scanning ? Commons.Color.accent : Commons.Color.popups.text
              RotationAnimation on rotation {
                from: 0
                to: 360
                duration: 800
                loops: Animation.Infinite
                running: root.scanning
              }
            }

            HoverHandler { id: refreshHover }
            MouseArea {
              anchors.fill: parent
              cursorShape: Qt.PointingHandCursor
              onClicked: root.refreshPorts()
            }
          }
        }
      }

      // Filter input
      Rectangle {
        width: parent.width
        height: Style.space(32)
        radius: Style.cornerRadius
        color: Style.normalFill
        border.width: 1
        border.color: filterInput.activeFocus ? Commons.Color.accent : Style.normalBorderColor

        TextInput {
          id: filterInput
          anchors.fill: parent
          anchors.leftMargin: Style.space(10)
          anchors.rightMargin: Style.space(10)
          verticalAlignment: TextInput.AlignVCenter
          color: Commons.Color.popups.text
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          clip: true
          text: root.filterQuery
          onTextChanged: root.filterQuery = text

          PlainText {
            anchors.fill: parent
            verticalAlignment: Text.AlignVCenter
            text: strings.t("panel.filter.placeholder")
            font.pixelSize: Style.font.caption
            color: Commons.Color.muted
            visible: !filterInput.text
          }
        }
      }

      // Port list
      Flickable {
        id: listFlick
        width: parent.width
        height: Math.min(listColumn.implicitHeight, Style.space(280))
        contentWidth: width
        contentHeight: listColumn.implicitHeight
        clip: true
        visible: root.visiblePorts.length > 0

        Column {
          id: listColumn
          width: parent.width
          spacing: Style.space(6)

          Repeater {
            model: root.visiblePorts

            delegate: Rectangle {
              id: rowCard
              required property var modelData
              readonly property bool isConfirming: PortsModel.matchesConfirmIdentity(modelData, root.confirmPid, root.confirmPort, root.confirmStartTime, root.confirmComm)
              readonly property string memLabel: PortsModel.formatMemory(modelData.rssKb)

              width: listColumn.width
              height: rowInner.implicitHeight + Style.space(14)
              radius: Style.cornerRadius
              color: rowHover.hovered ? Style.hoverFill : Style.normalFill
              border.width: 1
              border.color: isConfirming ? Commons.Color.urgent : (rowHover.hovered ? Style.hoverBorderColor : Style.normalBorderColor)

              Behavior on color {
                ColorAnimation { duration: Style.duration(120); easing.type: Easing.OutCubic }
              }

              HoverHandler { id: rowHover }

              Item {
                id: rowInner
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: Style.space(10)
                anchors.rightMargin: Style.space(8)
                implicitHeight: Math.max(infoCol.implicitHeight, actionRow.implicitHeight)

                Column {
                  id: infoCol
                  anchors.left: parent.left
                  anchors.right: actionRow.left
                  anchors.rightMargin: Style.space(8)
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(2)

                  Row {
                    spacing: Style.space(6)

                    PlainText {
                      text: ":" + String(modelData.port)
                      font.pixelSize: Style.font.body
                      font.bold: true
                      color: (modelData.kind === "system" || modelData.kind === "internal")
                        ? Commons.Color.muted
                        : Commons.Color.accent
                    }

                    PlainText {
                      text: modelData.process ? modelData.process : strings.t("panel.row.noProcess")
                      font.pixelSize: Style.font.body
                      elide: Text.ElideRight
                      width: Math.max(40, infoCol.width - Style.space(116))
                    }

                    Rectangle {
                      anchors.verticalCenter: parent.verticalCenter
                      height: Style.space(16)
                      width: kindText.implicitWidth + Style.space(8)
                      radius: Style.cornerRadius
                      color: modelData.kind === "dev"
                        ? Style.selectedFill
                        : Style.normalFill
                      border.width: 1
                      border.color: modelData.kind === "dev"
                        ? Commons.Color.accent
                        : Style.normalBorderColor

                      PlainText {
                        id: kindText
                        anchors.centerIn: parent
                        text: root.kindLabel(modelData.kind)
                        font.pixelSize: Math.max(9, Style.font.caption - 2)
                        font.bold: true
                        color: modelData.kind === "dev"
                          ? Commons.Color.accent
                          : Commons.Color.muted
                      }
                    }
                  }

                  PlainText {
                    width: parent.width
                    elide: Text.ElideRight
                    font.pixelSize: Style.font.caption
                    color: Commons.Color.muted
                    text: {
                      var meta = [modelData.displayHost]
                      if (modelData.pid > 0) meta.push(strings.t("panel.row.pid").arg(String(modelData.pid)))
                      if (rowCard.memLabel) meta.push(rowCard.memLabel)
                      return meta.join(" \u00B7 ")
                    }
                  }
                }

                Row {
                  id: actionRow
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(4)

                  // Open in browser (shown only for likely HTTP web dev servers to avoid 404s on RPC/API/DB sockets)
                  Rectangle {
                    visible: modelData.openable === true
                    width: Style.space(26)
                    height: Style.space(26)
                    radius: Style.cornerRadius
                    color: openHover.hovered ? Style.selectedFill : "transparent"

                    PlainText {
                      anchors.centerIn: parent
                      text: "\u{F03CC}"
                      font.pixelSize: Style.font.body
                    }

                    HoverHandler { id: openHover }
                    MouseArea {
                      anchors.fill: parent
                      cursorShape: Qt.PointingHandCursor
                      onClicked: root.openUrl(modelData.url)
                    }
                  }

                  // Copy URL / host:port
                  Rectangle {
                    width: Style.space(26)
                    height: Style.space(26)
                    radius: Style.cornerRadius
                    color: copyHover.hovered ? Style.selectedFill : "transparent"

                    PlainText {
                      anchors.centerIn: parent
                      text: "\u{F018F}"
                      font.pixelSize: Style.font.body
                    }

                    HoverHandler { id: copyHover }
                    MouseArea {
                      anchors.fill: parent
                      cursorShape: Qt.PointingHandCursor
                      onClicked: root.copyAddress(modelData.copyValue || modelData.url)
                    }
                  }

                  // Stop / Confirm kill (requires verified kernel process identity)
                  Rectangle {
                    visible: PortsModel.hasVerifiedIdentity(modelData)
                    width: rowCard.isConfirming ? confirmLabel.implicitWidth + Style.space(12) : Style.space(26)
                    height: Style.space(26)
                    radius: Style.cornerRadius
                    color: rowCard.isConfirming
                      ? Commons.Color.urgent
                      : (stopHover.hovered ? Style.selectedFill : "transparent")

                    PlainText {
                      id: confirmLabel
                      anchors.centerIn: parent
                      text: rowCard.isConfirming ? strings.t("panel.action.confirmStop") : "\u{F0667}"
                      font.pixelSize: rowCard.isConfirming ? Style.font.caption : Style.font.body
                      font.bold: rowCard.isConfirming
                      color: rowCard.isConfirming ? Commons.Color.popups.text : Commons.Color.urgent
                    }

                    HoverHandler { id: stopHover }
                    MouseArea {
                      anchors.fill: parent
                      cursorShape: Qt.PointingHandCursor
                      onClicked: root.requestStop(modelData)
                    }
                  }
                }
              }
            }
          }
        }
      }

      // Empty state
      Column {
        width: parent.width
        spacing: Style.space(4)
        visible: root.visiblePorts.length === 0
        topPadding: Style.space(14)
        bottomPadding: Style.space(14)

        PlainText {
          anchors.horizontalCenter: parent.horizontalCenter
          text: root.scanError
            ? root.scanError
            : (root.showAllPorts ? strings.t("panel.empty.all") : strings.t("panel.empty.dev"))
          font.pixelSize: Style.font.body
          color: root.scanError ? Commons.Color.urgent : Commons.Color.muted
        }

        PlainText {
          anchors.horizontalCenter: parent.horizontalCenter
          visible: !root.showAllPorts && !root.scanError
          text: strings.t("panel.empty.hint")
          font.pixelSize: Style.font.caption
          color: Commons.Color.muted
        }
      }

      // Status / feedback footer
      PlainText {
        width: parent.width
        visible: root.statusMessage !== ""
        text: root.statusMessage
        font.pixelSize: Style.font.caption
        color: Commons.Color.accent
        elide: Text.ElideRight
      }
    }
  }
}
