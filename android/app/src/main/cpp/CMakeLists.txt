cmake_minimum_required(VERSION 3.22)
project(motocomm-host CXX)
add_library(motocomm-host SHARED host.cpp)
target_link_libraries(motocomm-host ${CMAKE_DL_LIBS})
