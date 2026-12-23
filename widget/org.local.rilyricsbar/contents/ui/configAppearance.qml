import QtQuick
import QtQuick.Controls as QQC2
import QtQuick.Layouts
import org.kde.kirigami as Kirigami
import org.kde.kcmutils as KCM
import org.kde.kquickcontrols as KQuickControls

KCM.SimpleKCM {
    id: page
    property int cfg_fontScale
    property int cfg_panelOpacity
    property bool cfg_showCover
    property bool cfg_showNext
    property bool cfg_showTitle
    property color cfg_lyricColor
    property bool cfg_useAccentForLyric
    Kirigami.FormLayout {
        Kirigami.Separator { Kirigami.FormData.isSection: true; Kirigami.FormData.label: i18n("Size & background") }
        RowLayout { Kirigami.FormData.label: i18n("Text size:")
            QQC2.Slider { from: 60; to: 200; stepSize: 5; value: page.cfg_fontScale; onMoved: page.cfg_fontScale = value; Layout.preferredWidth: 220 }
            QQC2.Label { text: page.cfg_fontScale + "%" } }
        RowLayout { Kirigami.FormData.label: i18n("Background opacity:")
            QQC2.Slider { from: 0; to: 100; stepSize: 5; value: page.cfg_panelOpacity; onMoved: page.cfg_panelOpacity = value; Layout.preferredWidth: 220 }
            QQC2.Label { text: page.cfg_panelOpacity + "%" } }
        Kirigami.Separator { Kirigami.FormData.isSection: true; Kirigami.FormData.label: i18n("What to show") }
        QQC2.CheckBox { Kirigami.FormData.label: i18n("Album cover:"); text: i18n("Show"); checked: page.cfg_showCover; onToggled: page.cfg_showCover = checked }
        QQC2.CheckBox { Kirigami.FormData.label: i18n("Song title line:"); text: i18n("Show"); checked: page.cfg_showTitle; onToggled: page.cfg_showTitle = checked }
        QQC2.CheckBox { Kirigami.FormData.label: i18n("Next line:"); text: i18n("Show"); checked: page.cfg_showNext; onToggled: page.cfg_showNext = checked }
        Kirigami.Separator { Kirigami.FormData.isSection: true; Kirigami.FormData.label: i18n("Lyric colour") }
        QQC2.CheckBox { Kirigami.FormData.label: i18n("Follow accent:"); text: i18n("Use the album accent colour"); checked: page.cfg_useAccentForLyric; onToggled: page.cfg_useAccentForLyric = checked }
        KQuickControls.ColorButton { Kirigami.FormData.label: i18n("Custom colour:"); enabled: !page.cfg_useAccentForLyric; color: page.cfg_lyricColor; showAlphaChannel: false; onColorChanged: page.cfg_lyricColor = color }
    }
}
