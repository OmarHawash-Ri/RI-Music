import QtQuick
import org.kde.plasma.configuration

ConfigModel {
    ConfigCategory { name: i18n("Behaviour"); icon: "configure"; source: "configBehaviour.qml" }
    ConfigCategory { name: i18n("Appearance"); icon: "preferences-desktop-color"; source: "configAppearance.qml" }
    ConfigCategory { name: i18n("Text & shadow"); icon: "format-text-color"; source: "configText.qml" }
}
