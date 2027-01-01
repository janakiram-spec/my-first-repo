import fs from 'fs';
import path from 'path';

const manifestPath = path.resolve('android/app/src/main/AndroidManifest.xml');
const resDir = path.resolve('android/app/src/main/res');
const iconsSrcDir = path.resolve('assets/android-icons');

// 1. Patch AndroidManifest.xml with Android 10-16 BLE Permissions
if (fs.existsSync(manifestPath)) {
  let xml = fs.readFileSync(manifestPath, 'utf8');

  const permissions = [
    '<uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />',
    '<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />',
    '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" android:maxSdkVersion="30" />',
    '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
    '<uses-permission android:name="android.permission.BLUETOOTH_SCAN" />',
    '<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />',
    '<uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />'
  ];

  const missing = permissions.filter((line) => {
    const match = line.match(/android:name="([^"]+)"/);
    return match && !xml.includes(match[1]);
  });

  if (missing.length > 0) {
    xml = xml.replace('</manifest>', `\n    ${missing.join('\n    ')}\n</manifest>`);
    fs.writeFileSync(manifestPath, xml, 'utf8');
    console.log(`Patched AndroidManifest.xml with ${missing.length} BLE permission entries.`);
  } else {
    console.log('AndroidManifest.xml already contains BLE permissions.');
  }
} else {
  console.error('AndroidManifest.xml not found! Run npx cap add android first.');
  process.exit(1);
}

// 2. Copy custom UrbanFit PNG app icons into mipmap-* folders
if (fs.existsSync(iconsSrcDir)) {
  const folders = fs.readdirSync(iconsSrcDir);
  for (const folder of folders) {
    const srcFolder = path.join(iconsSrcDir, folder);
    const dstFolder = path.join(resDir, folder);
    if (!fs.statSync(srcFolder).isDirectory()) continue;
    fs.mkdirSync(dstFolder, { recursive: true });
    for (const file of fs.readdirSync(srcFolder)) {
      fs.copyFileSync(path.join(srcFolder, file), path.join(dstFolder, file));
    }
  }
  console.log('Copied UrbanFit custom app icons into Android res/mipmap-* folders.');
}
