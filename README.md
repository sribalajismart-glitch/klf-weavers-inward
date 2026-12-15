# KLF Weavers Inward – Android app

The phone app for weavers fabric inward at Kanka Lakshmi Fabrics (KLF) and Shri Kanaka Durga Fabrics (SKDF). It uses the Weavers Inward ERP on the office server (`D:\Own ERP\Weavers Fabric Inward`, port **8081**). It looks the same as the KLF Dispatch app.

## What it does
- **Login with your mobile number and PIN.** These are the same logins as the desktop. Staff can enter and fix slips for 24 hours. Delete and settle are for the admin only.
- **New inward:** search the open weaving order by weaver, PO, buyer or WO number. Then enter the weaver DC number and the piece meters. Enter moves to the next box.
- **Safety checks:** the app warns you about the following before saving:
  - a wrong piece length (4570 typed for 45.70)
  - meters going over the warp
  - the same DC number entered twice
  - an order that is already settled
- **Every save goes into the Google Running Sheet by itself.** Col K RECEIVED is added to and never overwritten.
- **Today:** the slips entered today. You can share one on Telegram or WhatsApp, or open the printed slip.
- **Unsaved entries are kept** if the Wi-Fi drops.
- **Yarn tab (v1.2): weaver orders and weft yarn.** These are the same screens and rules as the desktop:
  - Make or edit a weaver order. It waits for the owner's approval.
  - The owner approves the order and the wages.
  - After approval: share the order form PDF, deliver or return weft yarn, and ask for extra yarn (the owner approves it).
  - Each yarn slip prints as an 80mm slip on the Bluetooth or Wi-Fi/LAN slip printer, using the same connection as the KLF Dispatch app. Choose the printer once under Settings > Yarn slip printer > Find printers.
  - Each login sees only its own tabs: inward staff see the inward tabs, and Weaver order staff see only the Yarn tab.

## Get the APK
Every push to `main` builds the APK in the **Actions** tab. Open the latest "Build Android APK" run and download **KLF-Weavers-Inward-apk**. The download is a zip that contains `app-debug.apk`. Copy the APK to the phone and open it. Allow "Install unknown apps" if Android asks.

The app is signed with a fixed key (`android/app/klf-weavers.keystore`). Each new APK installs over the old one, so nobody has to uninstall and the settings are kept.

## First time on each phone
1. Connect the phone to the office Wi-Fi.
2. Open the app. On the login screen, check that the server address is `http://192.168.1.47:8081`. You can change it later under the gear icon.
3. Log in with your mobile number and PIN. On the first login you choose your own PIN.

The same screens also open in any phone browser at `http://192.168.1.47:8081/app/`, without installing anything.

## Build on a PC instead (Android Studio)
```
npm install
npx cap sync android
npx cap open android      # then Build > Build APK(s)
```

## Updating the screens
The web files are in `www/`. Copy the same `www/` contents to the server's `app\` folder so the browser version stays the same as the APK.
