Discord Social SDK (Android) Drop-In Instructions
=================================================

Place your downloaded Discord Social SDK files here before building the Android APK:

1. C++ Headers:
   android/app/src/main/cpp/discord_sdk/include/discordpp.h
   (If the SDK package includes cdiscord.h or extra headers alongside discordpp.h, copy them into this same include/ folder.)

2. Native Shared Library (64-bit ARM — arm64-v8a):
   android/app/src/main/jniLibs/arm64-v8a/libdiscord_partner_sdk.so

3. Optional AAR (if provided in your Discord Social SDK Android archive):
   android/app/libs/discord_partner_sdk.aar

Once these files are in place, CMakeLists.txt and Gradle will automatically switch
CYANIDE_HAS_DISCORD_SOCIAL_SDK=1 and link libdiscord_partner_sdk.so on rebuild.
