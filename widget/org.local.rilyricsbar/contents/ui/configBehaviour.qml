import QtQuick
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami
import org.kde.kcmutils as KCM

KCM.SimpleKCM {
    property bool cfg_hideWhenIdle
    Kirigami.FormLayout {
        QQC2.CheckBox { Kirigami.FormData.label: i18n("Visibility:"); text: i18n("Hide until something plays (music or video)"); checked: cfg_hideWhenIdle; onToggled: cfg_hideWhenIdle = checked }
    }
}
