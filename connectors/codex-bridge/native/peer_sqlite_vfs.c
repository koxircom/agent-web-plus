/* Registers a narrowly scoped named VFS and leaves SQLite's default untouched. */
#include <sqlite3ext.h>
#include <string.h>
SQLITE_EXTENSION_INIT1
#ifndef SQLITE_OK_LOAD_PERMANENTLY
#define SQLITE_OK_LOAD_PERMANENTLY (SQLITE_OK | (1 << 8))
#endif
static sqlite3_vfs peer_vfs;
static const char peer_name[] = "awp-peer-v1";
static int (*base_open)(sqlite3_vfs *, const char *, sqlite3_file *, int, int *);
static int peer_open(sqlite3_vfs *vfs, const char *path, sqlite3_file *file, int flags, int *out_flags) {
    if ((flags & SQLITE_OPEN_MAIN_DB) &&
        (!(flags & SQLITE_OPEN_READONLY) || (flags & (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE)))) {
        return SQLITE_READONLY;
    }
    return base_open(vfs, path, file, flags, out_flags);
}
static int peer_full_path(sqlite3_vfs *vfs, const char *path, int n, char *out) {
    const char *p; size_t len;
    (void)vfs;
    if (!path || strncmp(path,"/proc/self/fd/",14) != 0) return SQLITE_CANTOPEN;
    p=path+14;
    if (*p<'0' || *p>'9') return SQLITE_CANTOPEN;
    while (*p>='0' && *p<='9') p++;
    if (*p!='/') return SQLITE_CANTOPEN;
    for (; *p; p++) {
        if (*p=='/' && p[1]=='.' && (p[2]=='/' || p[2]=='\0' || (p[2]=='.' && (p[3]=='/' || p[3]=='\0')))) return SQLITE_CANTOPEN;
    }
    len=strlen(path);
    if (n<=0 || len+1>(size_t)n) return SQLITE_CANTOPEN;
    memcpy(out,path,len+1);
    return SQLITE_OK;
}
#ifdef _WIN32
__declspec(dllexport)
#endif
int sqlite3_awppeervfs_init(sqlite3 *db, char **err, const sqlite3_api_routines *api) {
    sqlite3_vfs *base; int result;
    (void)db; (void)err;
    SQLITE_EXTENSION_INIT2(api);
    base=sqlite3_vfs_find(NULL);
    if (!base || base->iVersion!=3 || strcmp(base->zName,"unix")!=0 || sqlite3_libversion_number()!=3040001) return SQLITE_ERROR;
    if (sqlite3_vfs_find(peer_name)) {
        return sqlite3_vfs_find(peer_name) == &peer_vfs ? SQLITE_OK_LOAD_PERMANENTLY : SQLITE_ERROR;
    }
    memcpy(&peer_vfs,base,sizeof(peer_vfs));base_open=base->xOpen;peer_vfs.pNext=NULL;peer_vfs.zName=peer_name;peer_vfs.xOpen=peer_open;peer_vfs.xFullPathname=peer_full_path;
    result=sqlite3_vfs_register(&peer_vfs,0);
    return result==SQLITE_OK ? SQLITE_OK_LOAD_PERMANENTLY : result;
}
