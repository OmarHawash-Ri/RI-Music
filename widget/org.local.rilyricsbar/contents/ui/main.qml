import QtQuick
import QtQuick.Layouts
import QtQuick.Effects
import org.kde.plasma.plasmoid
import org.kde.plasma.core as PlasmaCore
import org.kde.kirigami as Kirigami

// RI Lyrics Bar: the current synced lyric from RI Music (http://127.0.0.1:8991/now), in RI's glass look.
PlasmoidItem {
    id: root
    preferredRepresentation: fullRepresentation
    Plasmoid.backgroundHints: PlasmaCore.Types.NoBackground
    Layout.minimumWidth: 420
    Layout.minimumHeight: 100
    Layout.preferredWidth: 900
    Layout.preferredHeight: 124

    readonly property var cfg: Plasmoid.configuration
    readonly property int tsStyle: cfg.textStyle === "none" ? Text.Normal : (cfg.textStyle === "shadow" ? Text.Raised : Text.Outline)
    readonly property color tsColor: cfg.textStyleColor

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
    readonly property bool ready: online && title !== ""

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
        const p = np + 0.25
        let lo = 0, hi = lines.length - 1, idx = -1
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (lines[mid][0] <= p) { idx = mid; lo = mid + 1 } else hi = mid - 1 }
        if (idx !== current) current = idx
    }
    Timer { interval: root.playing ? 1500 : 4000; running: true; repeat: true; triggeredOnStart: true; onTriggered: root.poll() }
    Timer { interval: 250; running: root.playing; repeat: true; onTriggered: root.tick() }

    readonly property color accentC: Qt.rgba(accent[0] / 255, accent[1] / 255, accent[2] / 255, 1)
    readonly property color accentSoft: Qt.rgba(Math.min(1, accent[0] / 255 * 0.55 + 0.45), Math.min(1, accent[1] / 255 * 0.55 + 0.45), Math.min(1, accent[2] / 255 * 0.55 + 0.45), 1)
    readonly property color panelC: Qt.rgba(accent[0] / 255 * 0.10, accent[1] / 255 * 0.10, accent[2] / 255 * 0.10, 0.88)

    readonly property string curText: current >= 0 && lines.length ? (lines[current][1] || "•  •  •") : (plain !== "" ? "♪" : (ready ? "Looking for lyrics…" : (online ? "Play a song in RI Music" : "Open RI Music")))
    readonly property string nextText: lines.length && current + 1 < lines.length ? lines[current + 1][1] : ""

    Timer { id: hold; interval: 6000 }
    Connections { target: root; function onPlayingChanged() { if (!root.playing) hold.restart() } }

    fullRepresentation: Item {
        id: view
        opacity: (!root.cfg.hideWhenIdle || root.playing || hold.running) ? 1 : 0
        Behavior on opacity { NumberAnimation { duration: 450 } }
        property string shown: root.curText
        Connections { target: root; function onCurTextChanged() { fade.restart() } }
        SequentialAnimation {
            id: fade
            NumberAnimation { target: lyric; property: "opacity"; to: 0; duration: 90 }
            ScriptAction { script: view.shown = root.curText }
            ParallelAnimation {
                NumberAnimation { target: lyric; property: "opacity"; to: 1; duration: 220 }
                NumberAnimation { target: lyric; property: "y"; from: 6; to: 0; duration: 220; easing.type: Easing.OutCubic }
            }
        }

        Rectangle {
            id: pill
            anchors.fill: parent
            radius: Math.min(height / 2, 34)
            color: root.panelC
            opacity: Math.max(0.05, root.cfg.panelOpacity / 100)
            clip: true
            layer.enabled: true

            // soft accent bloom behind the cover, fading to the right
            Rectangle {
                anchors.fill: parent
                gradient: Gradient {
                    orientation: Gradient.Horizontal
                    GradientStop { position: 0.0; color: Qt.rgba(root.accentC.r, root.accentC.g, root.accentC.b, 0.34) }
                    GradientStop { position: 0.35; color: Qt.rgba(root.accentC.r, root.accentC.g, root.accentC.b, 0.06) }
                    GradientStop { position: 1.0; color: "transparent" }
                }
            }
            Rectangle {   // hairline glass edge
                anchors.fill: parent; radius: pill.radius; color: "transparent"
                border.width: 1; border.color: Qt.rgba(1, 1, 1, 0.14)
            }
            Rectangle {   // progress, drawn along the bottom edge
                x: pill.radius * 0.7
                y: parent.height - 6
                height: 3; radius: 1.5
                width: root.dur > 0 ? (parent.width - pill.radius * 1.4) * Math.min(1, root.nowPos / root.dur) : 0
                gradient: Gradient {
                    orientation: Gradient.Horizontal
                    GradientStop { position: 0.0; color: root.accentC }
                    GradientStop { position: 1.0; color: root.accentSoft }
                }
                opacity: 0.9
                Behavior on width { NumberAnimation { duration: 240 } }
            }
        }

        // ---- round cover, record style
        Item {
            id: coverBox
            visible: root.cfg.showCover
            x: 14; anchors.verticalCenter: parent.verticalCenter
            width: root.cfg.showCover ? parent.height - 28 : 0; height: parent.height - 28
            Rectangle { anchors.fill: parent; radius: width / 2; color: Qt.rgba(root.accentC.r * 0.18, root.accentC.g * 0.18, root.accentC.b * 0.18, 1) }
            Image { id: cover; anchors.fill: parent; source: root.art; fillMode: Image.PreserveAspectCrop; asynchronous: true; visible: false }
            MultiEffect {
                anchors.fill: cover; source: cover; maskEnabled: true; maskSource: coverMask
                opacity: cover.status === Image.Ready ? 1 : 0
            }
            Rectangle { id: coverMask; anchors.fill: parent; radius: width / 2; layer.enabled: true; visible: false }
            Text { anchors.centerIn: parent; text: "♪"; color: root.accentC; font.pixelSize: 34; visible: cover.status !== Image.Ready }
            Rectangle { anchors.fill: parent; radius: width / 2; color: "transparent"; border.width: 2; border.color: root.accentC }
            Rectangle {
                anchors.centerIn: parent; width: parent.width * 0.16; height: width; radius: width / 2
                color: "#08080b"; border.width: 1; border.color: Qt.rgba(1, 1, 1, 0.28)
            }
        }

        // ---- text
        Item {
            anchors {
                left: coverBox.right; right: logo.left; top: parent.top; bottom: parent.bottom
                leftMargin: root.cfg.showCover ? 20 : 30; rightMargin: 12
            }
            Text {
                id: meta
                style: root.tsStyle; styleColor: root.tsColor
                anchors { top: parent.top; topMargin: 15; left: parent.left; right: parent.right }
                text: root.ready ? (root.title + "  ·  " + root.artist) : "RI MUSIC"
                visible: root.cfg.showTitle; color: root.accentSoft
                font.pixelSize: Math.round(12 * root.cfg.fontScale / 100); font.letterSpacing: 1.6; font.weight: Font.Bold
                font.capitalization: Font.AllUppercase; elide: Text.ElideRight
            }
            Item {
                anchors { top: meta.bottom; topMargin: 6; left: parent.left; right: parent.right; bottom: nextL.top }
                Text {
                    id: lyric
                    style: root.tsStyle; styleColor: root.tsColor
                    width: parent.width; anchors.verticalCenter: parent.verticalCenter
                    text: view.shown
                    color: root.cfg.useAccentForLyric ? root.accentSoft : root.cfg.lyricColor
                    font.pixelSize: Math.round(27 * root.cfg.fontScale / 100); font.weight: Font.ExtraBold
                    elide: Text.ElideRight; maximumLineCount: 1
                }
            }
            Text {
                id: nextL
                style: root.tsStyle; styleColor: root.tsColor
                anchors { bottom: parent.bottom; bottomMargin: 16; left: parent.left; right: parent.right }
                text: root.nextText; visible: root.cfg.showNext; color: Qt.rgba(1, 1, 1, 0.5)
                font.pixelSize: Math.round(14 * root.cfg.fontScale / 100); font.weight: Font.DemiBold; elide: Text.ElideRight
            }
        }

        Image {
            id: logo
            source: "../images/ri.png"
            anchors { right: parent.right; rightMargin: 20; verticalCenter: parent.verticalCenter }
            width: 30; height: 30; sourceSize.width: 96; sourceSize.height: 96; smooth: true; opacity: 0.85
        }
    }
}
