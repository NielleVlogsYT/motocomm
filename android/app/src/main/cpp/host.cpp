// Starts Node.js (libnode.so, nodejs-mobile) and returns when it exits.
#include <dlfcn.h>
#include <jni.h>
#include <cstdio>
#include <string>
#include <vector>

extern "C" JNIEXPORT jint JNICALL
Java_com_motocomm_app_HostService_startNode(JNIEnv *env, jobject, jobjectArray jargs, jstring jlog) {
    const char *log = env->GetStringUTFChars(jlog, nullptr);
    freopen(log, "w", stdout);
    freopen(log, "a", stderr);
    setvbuf(stdout, nullptr, _IOLBF, 0);
    env->ReleaseStringUTFChars(jlog, log);

    // node::Start(int, char**), looked up by name so the build needs no Node.js headers.
    void *lib = dlopen("libnode.so", RTLD_NOW | RTLD_GLOBAL);
    auto start = lib ? reinterpret_cast<int (*)(int, char **)>(dlsym(lib, "_ZN4node5StartEiPPc")) : nullptr;
    if (!start) {
        fprintf(stderr, "%s\n", dlerror());
        return -1;
    }

    // Node.js expects its arguments next to each other in memory.
    std::string all;
    std::vector<size_t> at;
    const jsize n = env->GetArrayLength(jargs);
    for (jsize i = 0; i < n; i++) {
        auto arg = static_cast<jstring>(env->GetObjectArrayElement(jargs, i));
        const char *text = env->GetStringUTFChars(arg, nullptr);
        at.push_back(all.size());
        all.append(text).push_back('\0');
        env->ReleaseStringUTFChars(arg, text);
    }
    std::vector<char *> argv;
    for (size_t offset : at) argv.push_back(&all[offset]);
    argv.push_back(nullptr);
    return start(n, argv.data());
}
