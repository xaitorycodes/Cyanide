package xyz.f00lish.cyanide;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Hardware/Keystore-backed AES-256-GCM vault for Discord auth session tokens on Android.
 * Stored in SharedPreferences "cyanide_secure_vault" (excluded from cloud backup/device transfer).
 */
public final class SecureAuthVault {
    private static final String TAG = "CyanideVault";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "cyanide_auth_key_v1";
    private static final String PREF_NAME = "cyanide_secure_vault";
    private static final String PREF_KEY = "session_enc";
    private static final int GCM_TAG_BITS = 128;

    private SecureAuthVault() {}

    private static SecretKey getOrCreateKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        keyGen.init(
            new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return keyGen.generateKey();
    }

    public static synchronized boolean save(Context ctx, String plaintextJson) {
        if (ctx == null || plaintextJson == null) return false;
        try {
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] ciphertext = cipher.doFinal(plaintextJson.getBytes(StandardCharsets.UTF_8));
            ByteBuffer buf = ByteBuffer.allocate(4 + iv.length + ciphertext.length);
            buf.putInt(iv.length);
            buf.put(iv);
            buf.put(ciphertext);
            String encoded = Base64.encodeToString(buf.array(), Base64.NO_WRAP);
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
            return prefs.edit().putString(PREF_KEY, encoded).commit();
        } catch (Exception e) {
            Log.w(TAG, "Failed to encrypt auth session", e);
            return false;
        }
    }

    public static synchronized String read(Context ctx) {
        if (ctx == null) return "";
        try {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
            String encoded = prefs.getString(PREF_KEY, null);
            if (encoded == null || encoded.isEmpty()) return "";
            byte[] raw = Base64.decode(encoded, Base64.NO_WRAP);
            ByteBuffer buf = ByteBuffer.wrap(raw);
            int ivLen = buf.getInt();
            if (ivLen < 12 || ivLen > 32 || ivLen + 4 > raw.length) {
                clear(ctx);
                return "";
            }
            byte[] iv = new byte[ivLen];
            buf.get(iv);
            byte[] ciphertext = new byte[buf.remaining()];
            buf.get(ciphertext);

            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plain = cipher.doFinal(ciphertext);
            return new String(plain, StandardCharsets.UTF_8);
        } catch (Exception e) {
            Log.w(TAG, "Failed to decrypt stored auth session; clearing invalid vault entry", e);
            clear(ctx);
            return "";
        }
    }

    public static synchronized boolean clear(Context ctx) {
        if (ctx == null) return false;
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
        return prefs.edit().remove(PREF_KEY).commit();
    }
}
