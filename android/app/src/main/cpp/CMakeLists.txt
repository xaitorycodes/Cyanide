cmake_minimum_required(VERSION 3.22.1)
project(cyanide_discord_jni LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

set(DISCORD_SDK_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/discord_sdk/include")
set(DISCORD_SDK_HEADER "${DISCORD_SDK_INCLUDE_DIR}/discordpp.h")

set(DISCORD_SDK_SO "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libdiscord_partner_sdk.so")
if(NOT EXISTS "${DISCORD_SDK_SO}")
    set(DISCORD_SDK_SO "${CMAKE_CURRENT_SOURCE_DIR}/discord_sdk/lib/${ANDROID_ABI}/libdiscord_partner_sdk.so")
endif()

add_library(cyanide_discord_jni SHARED discord_presence_jni.cpp)
find_library(log-lib log)

if(EXISTS "${DISCORD_SDK_HEADER}" AND EXISTS "${DISCORD_SDK_SO}")
    message(STATUS "Cyanide: Discord Social SDK found (${DISCORD_SDK_SO}); building with native Rich Presence enabled.")
    add_library(discord_partner_sdk SHARED IMPORTED)
    set_target_properties(discord_partner_sdk PROPERTIES
        IMPORTED_LOCATION "${DISCORD_SDK_SO}"
    )
    target_include_directories(cyanide_discord_jni PRIVATE "${DISCORD_SDK_INCLUDE_DIR}")
    target_compile_definitions(cyanide_discord_jni PRIVATE CYANIDE_HAS_DISCORD_SOCIAL_SDK=1)
    target_link_libraries(cyanide_discord_jni PRIVATE discord_partner_sdk ${log-lib})
else()
    message(STATUS "Cyanide: Discord Social SDK binaries not found yet; building stub bridge (CYANIDE_HAS_DISCORD_SOCIAL_SDK=0).")
    target_compile_definitions(cyanide_discord_jni PRIVATE CYANIDE_HAS_DISCORD_SOCIAL_SDK=0)
    target_link_libraries(cyanide_discord_jni PRIVATE ${log-lib})
endif()
