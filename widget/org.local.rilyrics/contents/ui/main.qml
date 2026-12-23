import QtQuick
import QtQuick.Layouts
import QtQuick.Effects
import org.kde.plasma.plasmoid
import org.kde.plasma.core as PlasmaCore
import org.kde.kirigami as Kirigami

// RI Lyrics: reads RI Music's own now-playing feed (http://127.0.0.1:8991/now), so lyrics, cover and colours always match the app.
PlasmoidItem {
    id: root
    preferredRepresentation: fullRepresentation
    Plasmoid.backgroundHints: PlasmaCore.Types.NoBackground
    Layout.minimumWidth: Kirigami.Units.gridUnit * 14
    Layout.minimumHeight: Kirigami.Units.gridUnit * 16
    Layout.preferredWidth: Kirigami.Units.gridUnit * 21
    Layout.preferredHeight: Kirigami.Units.gridUnit * 30
    toolTipMainText: title !== "" ? title : "RI Lyrics"
    toolTipSubText: artist

    readonly property real u: Kirigami.Units.gridUnit

    // ---- state from RI Music
    property bool online: false
    property bool playing: false
    property string title: ""
    property string artist: ""
    property string art: ""
    property string trackId: ""
    property real dur: 0
    property real basePos: 0
    property double baseTs: Date.now()
    property real nowPos: 0
    property var accent: [250, 45, 85]
    property var lines: []
    property string plain: ""
    property int current: -1
    readonly property color cAccent: Qt.rgba(accent[0] / 255, accent[1] / 255, accent[2] / 255, 1)
    readonly property color cSoft: Qt.rgba(Math.min(1, accent[0] / 255 * 0.55 + 0.45), Math.min(1, accent[1] / 255 * 0.55 + 0.45), Math.min(1, accent[2] / 255 * 0.55 + 0.45), 1)

    function fmt(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ":" + (s % 60 < 10 ? "0" : "") + (s % 60) }

    function poll() {
        const x = new XMLHttpRequest()
        x.onreadystatechange = function () {
            if (x.readyState !== XMLHttpRequest.DONE) return
            if (x.status !== 200) { root.online = false; root.playing = false; return }
            try { root.apply(JSON.parse(x.responseText)) } catch (e) { root.online = false }
        }
        x.open("GET", "http://127.0.0.1:8991/now")
        x.send()
    }
    function apply(d) {
        online = true
        if (!d.title) { title = ""; artist = ""; art = ""; lines = []; plain = ""; playing = false; trackId = ""; current = -1; return }
        if (d.id !== trackId) { trackId = d.id; current = -1 }
        title = d.title; artist = d.artist || ""; art = d.art || ""; dur = d.dur || 0
        playing = !!d.playing
        if (d.accent && d.accent.length === 3) accent = d.accent
        const nl = (d.synced && d.lyrics) ? d.lyrics : []
        if (nl.length !== lines.length || (nl.length && nl[0][1] !== lines[0][1])) lines = nl   // same song: keep the array, no rebinding every poll
        if ((d.plain || "") !== plain) plain = d.plain || ""
        basePos = d.pos || 0; baseTs = d.ts || Date.now()
        tick()
    }
    function tick() {
        let np = playing ? basePos + (Date.now() - baseTs) / 1000 : basePos
        if (dur > 0) np = Math.min(np, dur)
        if (!playing || Math.abs(np - nowPos) >= 0.9) nowPos = np   // the progress bar only needs ~1 update a second; redrawing it 4x/s kept plasmashell busy
        if (!lines.length) return
        const p = np + 0.2
        let lo = 0, hi = lines.length - 1, idx = -1
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (lines[mid][0] <= p) { idx = mid; lo = mid + 1 } else hi = mid - 1 }
        if (idx !== current) current = idx
    }
    Timer { interval: root.playing ? 1500 : 4000; running: true; repeat: true; triggeredOnStart: true; onTriggered: root.poll() }
    Timer { interval: 250; running: root.playing; repeat: true; onTriggered: root.tick() }

    fullRepresentation: Item {
        id: view

        Rectangle {
            id: card
            anchors.fill: parent
            radius: root.u * 1.5
            color: Qt.rgba(0.03, 0.03, 0.05, 0.84)
            clip: true
            layer.enabled: true

            // blurred cover glow
            Image { id: glowImg; anchors.fill: parent; source: root.art; fillMode: Image.PreserveAspectCrop; visible: false; asynchronous: true; cache: true }
            MultiEffect {
                anchors.fill: parent; source: glowImg; autoPaddingEnabled: false
                blurEnabled: true; blurMax: 64; blur: 1.0; saturation: 0.8
                opacity: glowImg.status === Image.Ready ? 0.42 : 0
                Behavior on opacity { NumberAnimation { duration: 600 } }
            }
            // accent bloom top-left + shade at the bottom
            Rectangle {
                anchors.fill: parent
                gradient: Gradient {
                    GradientStop { position: 0.0; color: Qt.rgba(root.cAccent.r, root.cAccent.g, root.cAccent.b, 0.30) }
                    GradientStop { position: 0.45; color: "transparent" }
                    GradientStop { position: 1.0; color: Qt.rgba(0, 0, 0, 0.55) }
                }
            }
            Rectangle {
                anchors.fill: parent; radius: card.radius; color: "transparent"
                border.width: 1; border.color: Qt.rgba(1, 1, 1, 0.13)
            }

            // ------------------------------------------------ now playing
            ColumnLayout {
                anchors.fill: parent
                anchors.margins: root.u * 1.3
                spacing: root.u * 0.9
                visible: root.online && root.title !== ""

                RowLayout {
                    Layout.fillWidth: true
                    spacing: root.u * 0.9

                    Item {
                        Layout.preferredWidth: root.u * 4.2
                        Layout.preferredHeight: root.u * 4.2
                        Image { id: cover; anchors.fill: parent; source: root.art; fillMode: Image.PreserveAspectCrop; asynchronous: true; visible: false }
                        MultiEffect {
                            anchors.fill: cover; source: cover; maskEnabled: true; maskSource: coverMask
                            opacity: cover.status === Image.Ready ? 1 : 0
                        }
                        Rectangle { id: coverMask; anchors.fill: parent; radius: width / 2; layer.enabled: true; visible: false }
                        Rectangle {
                            anchors.fill: parent; radius: width / 2; color: "transparent"
                            border.width: 2; border.color: root.cAccent
                        }
                        Rectangle {   // record spindle
                            anchors.centerIn: parent; width: root.u * 0.7; height: width; radius: width / 2
                            color: "#08080b"; border.width: 1; border.color: Qt.rgba(1, 1, 1, 0.25)
                        }
                    }

                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.alignment: Qt.AlignVCenter
                        spacing: 2
                        Text {
                            Layout.fillWidth: true
                            text: root.title; color: "white"; elide: Text.ElideRight; maximumLineCount: 2; wrapMode: Text.WordWrap
                            font.pixelSize: Math.round(root.u * 1.2); font.weight: Font.ExtraBold
                        }
                        Text {
                            Layout.fillWidth: true
                            text: root.artist; color: root.cSoft; elide: Text.ElideRight
                            font.pixelSize: Math.round(root.u * 0.9); font.weight: Font.DemiBold
                        }
                    }
                    Image {
                        source: "../images/ri.png"; Layout.preferredWidth: root.u * 1.7; Layout.preferredHeight: root.u * 1.7
                        sourceSize.width: 96; sourceSize.height: 96; opacity: 0.9; smooth: true
                    }
                }

                // ---- synced lyrics
                ListView {
                    id: lv
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    visible: root.lines.length > 0
                    clip: true
                    interactive: false
                    model: root.lines.length
                    currentIndex: root.current
                    highlightRangeMode: ListView.StrictlyEnforceRange
                    preferredHighlightBegin: height * 0.28
                    preferredHighlightEnd: height * 0.5
                    highlightMoveDuration: 420
                    layer.enabled: true
                    layer.effect: MultiEffect {   // fade the top and bottom edges
                        maskEnabled: true
                        maskSource: fadeMask
                    }
                    delegate: Item {
                        width: lv.width
                        height: lineText.implicitHeight + root.u * 0.75
                        readonly property int dist: Math.abs(index - root.current)
                        Text {
                            id: lineText
                            width: parent.width
                            anchors.verticalCenter: parent.verticalCenter
                            text: (root.lines[index] && root.lines[index][1]) ? root.lines[index][1] : "•  •  •"
                            wrapMode: Text.WordWrap
                            color: dist === 0 ? "white" : Qt.rgba(1, 1, 1, dist === 1 ? 0.5 : (dist === 2 ? 0.32 : 0.2))
                            font.pixelSize: Math.round(dist === 0 ? root.u * 1.55 : root.u * 1.12)
                            font.weight: dist === 0 ? Font.ExtraBold : Font.DemiBold
                            Behavior on color { ColorAnimation { duration: 260 } }
                            Behavior on font.pixelSize { NumberAnimation { duration: 260; easing.type: Easing.OutCubic } }
                        }
                    }
                }
                // ---- unsynced lyrics or nothing found
                Flickable {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    visible: root.lines.length === 0 && root.plain !== ""
                    clip: true
                    contentHeight: plainText.implicitHeight
                    Text {
                        id: plainText; width: parent.width; text: root.plain; wrapMode: Text.WordWrap
                        color: Qt.rgba(1, 1, 1, 0.78); font.pixelSize: Math.round(root.u * 1.0); lineHeight: 1.3
                    }
                }
                Item {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    visible: root.lines.length === 0 && root.plain === ""
                    Text {
                        anchors.centerIn: parent; width: parent.width * 0.85; horizontalAlignment: Text.AlignHCenter
                        text: "Looking for lyrics…\n(or none exist for this song)"; wrapMode: Text.WordWrap
                        color: Qt.rgba(1, 1, 1, 0.4); font.pixelSize: Math.round(root.u * 1.0)
                    }
                }

                // ---- progress
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: root.u * 0.25
                    Rectangle {
                        Layout.fillWidth: true; Layout.preferredHeight: 4; radius: 2; color: Qt.rgba(1, 1, 1, 0.16)
                        Rectangle {
                            width: root.dur > 0 ? parent.width * Math.min(1, root.nowPos / root.dur) : 0
                            height: parent.height; radius: 2
                            gradient: Gradient {
                                orientation: Gradient.Horizontal
                                GradientStop { position: 0.0; color: root.cAccent }
                                GradientStop { position: 1.0; color: root.cSoft }
                            }
                            Behavior on width { NumberAnimation { duration: 240 } }
                        }
                    }
                    RowLayout {
                        Layout.fillWidth: true
                        Text { text: root.fmt(root.nowPos); color: Qt.rgba(1, 1, 1, 0.55); font.pixelSize: Math.round(root.u * 0.7) }
                        Item { Layout.fillWidth: true }
                        Text {
                            text: root.playing ? "●  playing" : "❚❚  paused"
                            color: root.playing ? root.cSoft : Qt.rgba(1, 1, 1, 0.4); font.pixelSize: Math.round(root.u * 0.62)
                        }
                        Item { Layout.fillWidth: true }
                        Text { text: root.fmt(root.dur); color: Qt.rgba(1, 1, 1, 0.55); font.pixelSize: Math.round(root.u * 0.7) }
                    }
                }
            }


            Item {   // fade mask for the lyrics list (kept outside the layout)
                id: fadeMask
                visible: false
                layer.enabled: true
                width: lv.width; height: lv.height
                Rectangle {
                    anchors.fill: parent
                    gradient: Gradient {
                        GradientStop { position: 0.0; color: "transparent" }
                        GradientStop { position: 0.14; color: "black" }
                        GradientStop { position: 0.82; color: "black" }
                        GradientStop { position: 1.0; color: "transparent" }
                    }
                }
            }

            // ------------------------------------------------ idle / offline
            ColumnLayout {
                anchors.centerIn: parent
                width: parent.width * 0.8
                spacing: root.u * 0.8
                visible: !(root.online && root.title !== "")
                Image { source: "../images/ri.png"; Layout.alignment: Qt.AlignHCenter; Layout.preferredWidth: root.u * 5; Layout.preferredHeight: root.u * 5; sourceSize.width: 256; sourceSize.height: 256; smooth: true; opacity: 0.95 }
                Text {
                    Layout.fillWidth: true; horizontalAlignment: Text.AlignHCenter; wrapMode: Text.WordWrap
                    text: root.online ? "Play a song in RI Music\nand its lyrics appear here" : "Open RI Music to see\nlyrics on your desktop"
                    color: Qt.rgba(1, 1, 1, 0.6); font.pixelSize: Math.round(root.u * 1.05); font.weight: Font.DemiBold
                }
            }
        }
    }
}
