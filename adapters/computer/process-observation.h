#include <libproc.h>

// Clang evaluates the SDK macro; Swift cannot import its expression directly.
static inline int berry_process_path_capacity(void)
{
    return PROC_PIDPATHINFO_MAXSIZE;
}
