# Only for this local build of the upstream Core tree. No release targets.
function(keepkey_watch_lab)
  add_executable(local_watch "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/watch.cpp")
  target_compile_options(local_watch PRIVATE -Oz)
  target_link_libraries(local_watch PRIVATE wallet version
    "${LAB_LIB}/libevent.a" "${LAB_LIB}/libnghttp2.a")
  set_target_properties(local_watch PROPERTIES CXX_STANDARD 14 OUTPUT_NAME watch
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/../bin")
  target_link_options(local_watch PRIVATE -Wl,-dead_strip -Wl,-dead_strip_dylibs)
endfunction()
cmake_language(DEFER CALL keepkey_watch_lab)
