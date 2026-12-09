cmake_minimum_required(VERSION 3.22)

project(app LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# libapp.so, which MainActivity loads: the C++ of the app, with its modules of uno/module.h, whose other files go next
# to main.cpp. The runtime, libuno.so and its headers, comes from the prefab package of its AAR, and the example module
# uses the looper of android and the logcat of log.
find_package(uno REQUIRED CONFIG)
add_library(app SHARED main.cpp)
target_link_libraries(app uno::uno android log)
