import QtQuick
import QtQuick.Controls as QQC2
import QtQuick.Layouts
import org.kde.kirigami as Kirigami
import org.kde.kcmutils as KCM
import org.kde.kquickcontrols as KQuickControls

KCM.SimpleKCM {
    id: page
    property string cfg_textStyle
    property color cfg_textStyleColor

    Kirigami.FormLayout {
        Kirigami.Separator { Kirigami.FormData.isSection: true; Kirigami.FormData.label: i18n("Text readability") }
        QQC2.ComboBox {
            id: styleBox
            Kirigami.FormData.label: i18n("Text effect:")
            model: [i18n("None"), i18n("Outline (line around the letters)"), i18n("Shadow")]
            currentIndex: page.cfg_textStyle === "none" ? 0 : (page.cfg_textStyle === "shadow" ? 2 : 1)
            onActivated: page.cfg_textStyle = ["none", "outline", "shadow"][currentIndex]
        }
        KQuickControls.ColorButton {
            Kirigami.FormData.label: i18n("Effect colour:")
            color: page.cfg_textStyleColor
            showAlphaChannel: false
            onColorChanged: page.cfg_textStyleColor = color
        }
        Rectangle {
            Kirigami.FormData.label: i18n("Preview:")
            implicitWidth: 260; implicitHeight: 64; color: "#6b6f80"
            Text {
                anchors.centerIn: parent; text: "Sunday 21°"; color: "white"; font.pixelSize: 26; font.weight: Font.DemiBold
                style: page.cfg_textStyle === "none" ? Text.Normal : (page.cfg_textStyle === "shadow" ? Text.Raised : Text.Outline)
                styleColor: page.cfg_textStyleColor
            }
        }
        QQC2.Label { text: i18n("Applies to every text in this widget."); opacity: 0.7; Layout.maximumWidth: 360; wrapMode: Text.Wrap }
    }
}
