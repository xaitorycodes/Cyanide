#include <jni.h>
#include <android/log.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <queue>
#include <sstream>
#include <string>
#include <thread>
#include <type_traits>
#include <utility>

#define LOG_TAG "CyanideDiscordJNI"
#define ALOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define ALOGW(...) __android_log_print(ANDROID_LOG_WARN, LOG_TAG, __VA_ARGS__)
#define ALOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

#ifndef CYANIDE_HAS_DISCORD_SOCIAL_SDK
#define CYANIDE_HAS_DISCORD_SOCIAL_SDK 0
#endif

#if CYANIDE_HAS_DISCORD_SOCIAL_SDK
#define DISCORDPP_IMPLEMENTATION
#include "discordpp.h"
#endif

namespace {

std::string jstringToStdString(JNIEnv* env, jstring value) {
    if (!env || !value) return {};
    const char* chars = env->GetStringUTFChars(value, nullptr);
    if (!chars) return {};
    std::string out(chars);
    env->ReleaseStringUTFChars(value, chars);
    return out;
}

std::string jsonEscape(const std::string& input) {
    std::string out;
    out.reserve(input.size() + 8);
    for (unsigned char c : input) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned int>(c));
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
                break;
        }
    }
    return out;
}

std::string clampDiscordField(const std::string& raw, const char* fallback) {
    std::string cleaned = raw;
    // Trim leading/trailing whitespace
    size_t start = cleaned.find_first_not_of(" \t\r\n");
    if (start == std::string::npos) {
        cleaned = fallback ? fallback : "Cyanide";
    } else {
        size_t end = cleaned.find_last_not_of(" \t\r\n");
        cleaned = cleaned.substr(start, end - start + 1);
    }
    if (cleaned.size() > 128) {
        cleaned.resize(128);
    }
    if (cleaned.size() < 2) {
        cleaned.push_back(' ');
    }
    return cleaned;
}

bool startsWithHttp(const std::string& url) {
    return url.rfind("https://", 0) == 0 || url.rfind("http://", 0) == 0;
}

bool isGenericAlbumName(const std::string& raw) {
    std::string lower;
    lower.reserve(raw.size());
    for (unsigned char c : raw) {
        if (c >= 'A' && c <= 'Z') {
            lower.push_back(static_cast<char>(c + ('a' - 'A')));
        } else {
            lower.push_back(static_cast<char>(c));
        }
    }
    size_t s = lower.find_first_not_of(" \t\r\n");
    if (s == std::string::npos) return true;
    size_t e = lower.find_last_not_of(" \t\r\n");
    std::string trimmed = lower.substr(s, e - s + 1);
    return trimmed == "liked music"
        || trimmed == "liked songs"
        || trimmed == "youtube playlist"
        || trimmed == "youtube music"
        || trimmed == "youtube"
        || trimmed == "cyanide"
        || trimmed == "single"
        || trimmed == "unknown album"
        || trimmed == "unknown";
}

#if CYANIDE_HAS_DISCORD_SOCIAL_SDK
template <typename ClientT, typename = void>
struct HasClearRichPresenceZeroArg : std::false_type {};

template <typename ClientT>
struct HasClearRichPresenceZeroArg<
    ClientT,
    std::void_t<decltype(std::declval<ClientT&>().ClearRichPresence())>>
    : std::true_type {};

template <typename ClientT>
void invokeClearRichPresence(ClientT& client) {
    if constexpr (HasClearRichPresenceZeroArg<ClientT>::value) {
        client.ClearRichPresence();
    } else {
        client.ClearRichPresence([](discordpp::ClientResult) {});
    }
}
#endif

class DiscordPresenceBridge {
public:
    static DiscordPresenceBridge& instance() {
        static DiscordPresenceBridge inst;
        return inst;
    }

    ~DiscordPresenceBridge() {
        disconnect();
    }

    bool isSdkBundled() const {
        return CYANIDE_HAS_DISCORD_SOCIAL_SDK != 0;
    }

    void connect(uint64_t appId, const std::string& accessToken) {
#if !CYANIDE_HAS_DISCORD_SOCIAL_SDK
        (void)appId;
        (void)accessToken;
        std::lock_guard<std::mutex> lock(stateMutex_);
        connected_ = false;
        status_ = "sdk_missing";
        lastError_ = "Place discordpp.h and libdiscord_partner_sdk.so and rebuild APK.";
        return;
#else
        if (appId == 0 || accessToken.empty()) {
            return;
        }
        ensureWorkerRunning();
        enqueueTask([this, appId, accessToken]() {
            connectOnWorker(appId, accessToken);
        });
#endif
    }

    void updateRichPresence(
        const std::string& details,
        const std::string& state,
        const std::string& album,
        const std::string& artworkUrl,
        int64_t startEpochMs,
        int64_t endEpochMs,
        int statusDisplayType
    ) {
#if !CYANIDE_HAS_DISCORD_SOCIAL_SDK
        (void)details;
        (void)state;
        (void)album;
        (void)artworkUrl;
        (void)startEpochMs;
        (void)endEpochMs;
        (void)statusDisplayType;
        return;
#else
        if (!running_.load()) {
            return;
        }
        enqueueTask([this, details, state, album, artworkUrl, startEpochMs, endEpochMs, statusDisplayType]() {
            updateRichPresenceOnWorker(details, state, album, artworkUrl, startEpochMs, endEpochMs, statusDisplayType);
        });
#endif
    }

    void clearRichPresence() {
#if !CYANIDE_HAS_DISCORD_SOCIAL_SDK
        return;
#else
        if (!running_.load()) {
            return;
        }
        enqueueTask([this]() {
            clearRichPresenceOnWorker();
        });
#endif
    }

    void disconnect() {
#if !CYANIDE_HAS_DISCORD_SOCIAL_SDK
        std::lock_guard<std::mutex> lock(stateMutex_);
        connected_ = false;
        status_ = "sdk_missing";
        return;
#else
        std::thread toJoin;
        {
            std::lock_guard<std::mutex> lifeLock(lifecycleMutex_);
            if (running_.load()) {
                enqueueTask([this]() {
                    disconnectOnWorker();
                });
                stopRequested_.store(true);
                queueCv_.notify_all();
                if (worker_.joinable()) {
                    toJoin = std::move(worker_);
                }
            }
        }
        if (toJoin.joinable()) {
            toJoin.join();
        }
        std::lock_guard<std::mutex> lock(stateMutex_);
        connected_ = false;
        status_ = "disconnected";
#endif
    }

    std::string getStatusJson() const {
        std::lock_guard<std::mutex> lock(stateMutex_);
        std::ostringstream oss;
        oss << "{\"sdkBundled\":" << (CYANIDE_HAS_DISCORD_SOCIAL_SDK ? "true" : "false")
            << ",\"connected\":" << (connected_ ? "true" : "false")
            << ",\"status\":\"" << jsonEscape(status_) << "\""
            << ",\"error\":\"" << jsonEscape(lastError_) << "\"}";
        return oss.str();
    }

private:
    DiscordPresenceBridge() = default;

    mutable std::mutex stateMutex_;
    bool connected_ = false;
    std::string status_ = CYANIDE_HAS_DISCORD_SOCIAL_SDK ? "idle" : "sdk_missing";
    std::string lastError_ = CYANIDE_HAS_DISCORD_SOCIAL_SDK
        ? ""
        : "Place discordpp.h and libdiscord_partner_sdk.so and rebuild APK.";

#if CYANIDE_HAS_DISCORD_SOCIAL_SDK
    std::mutex lifecycleMutex_;
    std::mutex queueMutex_;
    std::condition_variable queueCv_;
    std::queue<std::function<void()>> tasks_;
    std::thread worker_;
    std::atomic<bool> running_{false};
    std::atomic<bool> stopRequested_{false};
    std::atomic<uint64_t> generation_{0};

    std::unique_ptr<discordpp::Client> client_;
    uint64_t appId_ = 0;
    std::string currentToken_;
    bool hasPendingActivity_ = false;
    discordpp::Activity pendingActivity_;

    void ensureWorkerRunning() {
        std::lock_guard<std::mutex> lifeLock(lifecycleMutex_);
        if (running_.load() && worker_.joinable()) {
            return;
        }
        stopRequested_.store(false);
        running_.store(true);
        worker_ = std::thread([this]() {
            workerLoop();
        });
    }

    void enqueueTask(std::function<void()> fn) {
        {
            std::lock_guard<std::mutex> lock(queueMutex_);
            tasks_.push(std::move(fn));
        }
        queueCv_.notify_one();
    }

    void workerLoop() {
        ALOGI("Discord worker thread started");
        while (true) {
            std::queue<std::function<void()>> batch;
            {
                std::unique_lock<std::mutex> lock(queueMutex_);
                if (tasks_.empty() && !stopRequested_.load()) {
                    queueCv_.wait_for(lock, std::chrono::milliseconds(50), [this]() {
                        return !tasks_.empty() || stopRequested_.load();
                    });
                }
                std::swap(batch, tasks_);
            }

            while (!batch.empty()) {
                try {
                    batch.front()();
                } catch (...) {
                    ALOGE("Exception inside Discord task");
                }
                batch.pop();
            }

            if (client_) {
                try {
                    discordpp::RunCallbacks();
                } catch (...) {
                    ALOGE("Exception inside discordpp::RunCallbacks()");
                }
            }

            if (stopRequested_.load()) {
                std::lock_guard<std::mutex> lock(queueMutex_);
                if (tasks_.empty()) {
                    break;
                }
            }
        }
        running_.store(false);
        ALOGI("Discord worker thread stopped");
    }

    void connectOnWorker(uint64_t appId, const std::string& accessToken) {
        if (client_ && appId_ == appId && currentToken_ == accessToken) {
            return;
        }

        const bool sameClient = client_ && appId_ == appId;
        appId_ = appId;
        currentToken_ = accessToken;
        uint64_t gen = ++generation_;

        if (!sameClient) {
            if (client_) {
                try {
                    invokeClearRichPresence(*client_);
                    client_->Disconnect();
                } catch (...) {
                }
                client_.reset();
            }

            client_ = std::make_unique<discordpp::Client>();
            client_->SetApplicationId(appId_);
            client_->SetStatusChangedCallback([this, gen](
                discordpp::Client::Status status,
                discordpp::Client::Error error,
                int32_t errorDetail
            ) {
                if (gen != generation_.load()) return;
                bool isReady = (status == discordpp::Client::Status::Ready);
                {
                    std::lock_guard<std::mutex> lock(stateMutex_);
                    connected_ = isReady;
                    status_ = discordpp::Client::StatusToString(status);
                    if (isReady) {
                        lastError_.clear();
                    } else if (error != discordpp::Client::Error::None) {
                        lastError_ = discordpp::Client::ErrorToString(error) +
                            " (" + std::to_string(errorDetail) + ")";
                    }
                }
                ALOGI("Discord client status changed: %s", discordpp::Client::StatusToString(status).c_str());

                if (isReady && hasPendingActivity_ && client_) {
                    client_->UpdateRichPresence(pendingActivity_, [this, gen](discordpp::ClientResult res) {
                        if (gen != generation_.load()) return;
                        if (!res.Successful()) {
                            std::lock_guard<std::mutex> lock(stateMutex_);
                            lastError_ = res.Error();
                            ALOGW("Flush UpdateRichPresence failed: %s", res.Error().c_str());
                        }
                    });
                }
            });
        }

        {
            std::lock_guard<std::mutex> lock(stateMutex_);
            status_ = "updating_token";
            lastError_.clear();
        }

        client_->UpdateToken(
            discordpp::AuthorizationTokenType::Bearer,
            currentToken_,
            [this, gen](discordpp::ClientResult result) {
                if (gen != generation_.load()) return;
                if (result.Successful()) {
                    {
                        std::lock_guard<std::mutex> lock(stateMutex_);
                        status_ = "connecting";
                        lastError_.clear();
                    }
                    if (client_) {
                        client_->Connect();
                    }
                } else {
                    {
                        std::lock_guard<std::mutex> lock(stateMutex_);
                        connected_ = false;
                        status_ = "token_error";
                        lastError_ = result.Error();
                    }
                    ALOGW("Discord UpdateToken failed: %s", result.Error().c_str());
                }
            }
        );
    }

    void updateRichPresenceOnWorker(
        const std::string& details,
        const std::string& state,
        const std::string& album,
        const std::string& artworkUrl,
        int64_t startEpochMs,
        int64_t endEpochMs,
        int statusDisplayType
    ) {
        if (!client_) return;

        discordpp::StatusDisplayTypes displayEnum = discordpp::StatusDisplayTypes::Details;
        if (statusDisplayType == 0) {
            displayEnum = discordpp::StatusDisplayTypes::Name;
        } else if (statusDisplayType == 1) {
            displayEnum = discordpp::StatusDisplayTypes::State;
        }

        discordpp::Activity activity;
        activity.SetApplicationId(appId_);
        activity.SetType(discordpp::ActivityTypes::Listening);
        activity.SetStatusDisplayType(std::optional<discordpp::StatusDisplayTypes>(displayEnum));
        activity.SetName("Cyanide");
        activity.SetDetails(clampDiscordField(details, "Cyanide"));
        activity.SetState(clampDiscordField(state, "Unknown Artist"));
        ALOGI("UpdateRichPresence displayType=%d", static_cast<int>(displayEnum));

        discordpp::ActivityAssets assets;
        bool hasAssets = false;
        if (startsWithHttp(artworkUrl)) {
            assets.SetLargeImage(artworkUrl.size() > 256 ? artworkUrl.substr(0, 256) : artworkUrl);
            hasAssets = true;
        }
        if (!album.empty() && !isGenericAlbumName(album)) {
            assets.SetLargeText(clampDiscordField(album, "Cyanide"));
            hasAssets = true;
        }
        if (hasAssets) {
            activity.SetAssets(assets);
        }

        if (startEpochMs > 0) {
            discordpp::ActivityTimestamps ts;
            ts.SetStart(static_cast<uint64_t>(startEpochMs));
            if (endEpochMs > startEpochMs) {
                ts.SetEnd(static_cast<uint64_t>(endEpochMs));
            }
            activity.SetTimestamps(ts);
        }

        pendingActivity_ = activity;
        hasPendingActivity_ = true;

        bool readyNow = false;
        {
            std::lock_guard<std::mutex> lock(stateMutex_);
            readyNow = connected_;
        }
        if (readyNow) {
            uint64_t gen = generation_.load();
            client_->UpdateRichPresence(pendingActivity_, [this, gen](discordpp::ClientResult result) {
                if (gen != generation_.load()) return;
                if (!result.Successful()) {
                    std::lock_guard<std::mutex> lock(stateMutex_);
                    lastError_ = result.Error();
                    ALOGW("UpdateRichPresence failed: %s", result.Error().c_str());
                }
            });
        }
    }

    void clearRichPresenceOnWorker() {
        hasPendingActivity_ = false;
        if (!client_) return;
        try {
            invokeClearRichPresence(*client_);
        } catch (...) {
            ALOGW("ClearRichPresence exception");
        }
    }

    void disconnectOnWorker() {
        ++generation_;
        hasPendingActivity_ = false;
        currentToken_.clear();
        if (client_) {
            try {
                invokeClearRichPresence(*client_);
                client_->Disconnect();
                discordpp::RunCallbacks();
            } catch (...) {
            }
            client_.reset();
        }
        std::lock_guard<std::mutex> lock(stateMutex_);
        connected_ = false;
        status_ = "disconnected";
    }
#endif
};

} // namespace

extern "C" JNIEXPORT jboolean JNICALL
Java_xyz_f00lish_cyanide_DiscordPresenceManager_nativeIsSdkBundled(JNIEnv*, jclass) {
    return DiscordPresenceBridge::instance().isSdkBundled() ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_xyz_f00lish_cyanide_DiscordPresenceManager_nativeConnect(
    JNIEnv* env,
    jclass,
    jlong applicationId,
    jstring accessToken
) {
    if (applicationId <= 0) return;
    std::string token = jstringToStdString(env, accessToken);
    if (token.empty()) return;
    DiscordPresenceBridge::instance().connect(static_cast<uint64_t>(applicationId), token);
}

extern "C" JNIEXPORT void JNICALL
Java_xyz_f00lish_cyanide_DiscordPresenceManager_nativeUpdateRichPresence(
    JNIEnv* env,
    jclass,
    jstring details,
    jstring state,
    jstring album,
    jstring artworkUrl,
    jlong startEpochMs,
    jlong endEpochMs,
    jint statusDisplayType
) {
    DiscordPresenceBridge::instance().updateRichPresence(
        jstringToStdString(env, details),
        jstringToStdString(env, state),
        jstringToStdString(env, album),
        jstringToStdString(env, artworkUrl),
        static_cast<int64_t>(startEpochMs),
        static_cast<int64_t>(endEpochMs),
        static_cast<int>(statusDisplayType)
    );
}

extern "C" JNIEXPORT void JNICALL
Java_xyz_f00lish_cyanide_DiscordPresenceManager_nativeClearRichPresence(JNIEnv*, jclass) {
    DiscordPresenceBridge::instance().clearRichPresence();
}

extern "C" JNIEXPORT void JNICALL
Java_xyz_f00lish_cyanide_DiscordPresenceManager_nativeDisconnect(JNIEnv*, jclass) {
    DiscordPresenceBridge::instance().disconnect();
}

extern "C" JNIEXPORT jstring JNICALL
Java_xyz_f00lish_cyanide_DiscordPresenceManager_nativeGetStatus(JNIEnv* env, jclass) {
    std::string json = DiscordPresenceBridge::instance().getStatusJson();
    return env->NewStringUTF(json.c_str());
}
