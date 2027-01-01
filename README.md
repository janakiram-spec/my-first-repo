# UrbanFit Companion — Native Android APK (Urban Pro Watch)

A true native Android `.apk` companion app for the **Urban Pro** smartwatch built with **Capacitor 7** and **@capacitor-community/bluetooth-le**.

## Build Your APK in 3 Minutes (No Android Studio Needed)

1. Unzip this package on your computer or phone.
2. Create a new **free GitHub repository** at https://github.com/new (name it `urbanfit-companion`, public or private).
3. Upload all files and folders from this ZIP (make sure the hidden `.github/workflows/build-apk.yml` file is included!).
4. Open the **Actions** tab in your GitHub repo → click **Build UrbanFit Android APK** → wait ~3 minutes for the green checkmark → scroll to **Artifacts** and download **UrbanFit-Companion-APK**.
5. Unzip **UrbanFit-Companion.apk** on your Android phone, tap it, allow **Install unknown apps**, and open **UrbanFit Companion**!

## Build Locally (Optional — Requires Node 20+, JDK 21, Android SDK)

```bash
npm install
npm run build
npx cap add android
npx cap sync android
node scripts/patch-android.mjs
cd android && ./gradlew assembleDebug
```

The compiled APK will be at `android/app/build/outputs/apk/debug/app-debug.apk`.
