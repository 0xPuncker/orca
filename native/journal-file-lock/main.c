/*
 * Holds the standard SQLite main-file lock without opening or modifying SQLite, and on request
 * removes the journal while still holding it, so no SQLite connection can open or write the
 * file between the last check and the removal.
 *
 *   journal-file-lock <main> --check   prints "eligible" when the file may be locked here
 *   journal-file-lock <main>           prints "locked"; then a "retire <wal bytes>" line on stdin
 *                                      removes the main file, a -wal of exactly that size (the
 *                                      caller proved its frames were absorbed) and the -shm, and
 *                                      prints "retired". End of input releases the lock untouched.
 *
 * Exit codes: 0 done, 2 usage, 3 open/stat failed, 4 unsupported file or storage, 5 close
 * failed, 6 lock held by another process, 7 companions not removable (main kept), 8 removal
 * failed.
 * On OS failure, stdout also carries "failed <step> <errno class>" without file details.
 */
#ifndef _WIN32
#define _GNU_SOURCE
#endif
#include <stdio.h>
#include <stdlib.h>

static int fail(const char *step, const char *code, int status) {
  printf("failed %s %s\n", step, code);
  fflush(stdout);
  return status;
}

#ifdef _WIN32
#define _WIN32_WINNT 0x0602
#include <windows.h>
#include <string.h>
#include <wchar.h>

static int fail_windows(const char *step, DWORD error, int status) {
  switch (error) {
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION:
    case ERROR_BUSY:
    case ERROR_DELETE_PENDING:
    case ERROR_USER_MAPPED_FILE: return fail(step, "EBUSY", status);
    case ERROR_PRIVILEGE_NOT_HELD: return fail(step, "EPERM", status);
    case ERROR_ACCESS_DENIED: return fail(step, "EACCES", status);
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND: return fail(step, "ENOENT", status);
    case ERROR_WRITE_PROTECT: return fail(step, "EROFS", status);
    case ERROR_IO_DEVICE: return fail(step, "EIO", status);
    case ERROR_DISK_FULL:
    case ERROR_HANDLE_DISK_FULL: return fail(step, "ENOSPC", status);
    case ERROR_INVALID_PARAMETER: return fail(step, "EINVAL", status);
    default: return fail(step, "other", status);
  }
}

/* Returns 1 for "retire <bytes>", storing the WAL size the caller absorbed. */
static int read_command(unsigned long long *wal) {
  char line[64];
  const char *p = line + 7;
  if (!fgets(line, sizeof line, stdin) || strncmp(line, "retire ", 7) != 0) return 0;
  if (*p < '0' || *p > '9') return 0;
  *wal = 0;
  for (; *p >= '0' && *p <= '9'; p++) {
    if (*wal > (~0ULL - 9) / 10) return 0;
    *wal = *wal * 10 + (unsigned long long)(*p - '0');
  }
  /* Sizes are compared as signed file offsets, where a negative one would mean "any size". */
  if (*wal > 0x7fffffffffffffffULL) return 0;
  return strcmp(p, "\n") == 0 || strcmp(p, "\r\n") == 0;
}

/* A companion may be absent; a WAL is removed only at exactly the size the caller absorbed. */
static int companion_ok(const wchar_t *main, const wchar_t *suffix, long long size) {
  wchar_t name[32768];
  if (swprintf(name, 32768, L"%ls%ls", main, suffix) < 0) return 0;
  WIN32_FILE_ATTRIBUTE_DATA data;
  if (!GetFileAttributesExW(name, GetFileExInfoStandard, &data)) {
    return GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND;
  }
  if (data.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) return 0;
  return size < 0 ||
         (((unsigned long long)data.nFileSizeHigh << 32) | data.nFileSizeLow) ==
             (unsigned long long)size;
}

static int remove_companion(const wchar_t *main, const wchar_t *suffix) {
  wchar_t name[32768];
  if (swprintf(name, 32768, L"%ls%ls", main, suffix) < 0) return fail("unlink", "other", 8);
  if (DeleteFileW(name)) return 0;
  DWORD error = GetLastError();
  return error == ERROR_FILE_NOT_FOUND ? 0 : fail_windows("unlink", error, 8);
}

int wmain(int argc, wchar_t **argv) {
  if (argc > 1 && (wcscmp(argv[1], L"--guarded-rename") == 0 ||
                   wcscmp(argv[1], L"--guarded-invalidate") == 0)) return fail("lock", "unsupported", 4);
  if (argc == 4 && wcscmp(argv[1], L"--rename-no-replace") == 0) {
    if (MoveFileW(argv[2], argv[3])) return 0;
    DWORD error = GetLastError();
    if (error == ERROR_ALREADY_EXISTS || error == ERROR_FILE_EXISTS) return fail("rename", "EEXIST", 9);
    return fail_windows("rename", error, 8);
  }
  if (argc != 2 && argc != 3) return 2;
  int check = argc == 3 && wcscmp(argv[2], L"--check") == 0;
  if (argc == 3 && !check) return 2;
  /* Sharing only delete keeps every other opener, SQLite included, out while this is held. */
  HANDLE file = CreateFileW(argv[1], check ? FILE_READ_ATTRIBUTES : GENERIC_READ | DELETE,
                           check ? FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE : FILE_SHARE_DELETE,
                           NULL, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (file == INVALID_HANDLE_VALUE) {
    DWORD error = GetLastError();
    return error == ERROR_SHARING_VIOLATION ? fail_windows("lock", error, 6) :
                                             fail_windows("open", error, 3);
  }
  BY_HANDLE_FILE_INFORMATION info;
  wchar_t fs[32], volume[MAX_PATH], final[32768];
  DWORD final_length = GetFinalPathNameByHandleW(file, final, 32768, FILE_NAME_NORMALIZED);
  if (final_length == 0 || final_length >= 32768 || !GetFileInformationByHandle(file, &info) ||
      !GetVolumePathNameW(final, volume, MAX_PATH) ||
      !GetVolumeInformationByHandleW(file, NULL, 0, NULL, NULL, NULL, fs, 32)) {
    DWORD error = final_length >= 32768 ? ERROR_INSUFFICIENT_BUFFER : GetLastError();
    CloseHandle(file); return fail_windows("stat", error, 3);
  }
  if (info.nNumberOfLinks != 1 ||
      (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) ||
      GetDriveTypeW(volume) != DRIVE_FIXED || wcscmp(fs, L"NTFS") != 0) {
    CloseHandle(file); return 4;
  }
  HANDLE named = CreateFileW(argv[1], 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                            NULL, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  BY_HANDLE_FILE_INFORMATION current;
  int same = named != INVALID_HANDLE_VALUE && GetFileInformationByHandle(named, &current) &&
             current.dwVolumeSerialNumber == info.dwVolumeSerialNumber &&
             current.nFileIndexHigh == info.nFileIndexHigh && current.nFileIndexLow == info.nFileIndexLow;
  if (named != INVALID_HANDLE_VALUE && !CloseHandle(named)) same = 0;
  if (!same) { CloseHandle(file); return 4; }
  if (check) {
    puts("eligible"); fflush(stdout);
    return CloseHandle(file) ? 0 : 5;
  }
  puts("locked"); fflush(stdout);
  unsigned long long wal = 0;
  if (!read_command(&wal)) {
    return CloseHandle(file) ? 0 : 5;
  }
  /* A rollback journal of any size means an interrupted transaction: keep everything. */
  {
    wchar_t rollback[32768];
    if (swprintf(rollback, 32768, L"%ls-journal", argv[1]) < 0 ||
        GetFileAttributesW(rollback) != INVALID_FILE_ATTRIBUTES ||
        !companion_ok(argv[1], L"-wal", (long long)wal) || !companion_ok(argv[1], L"-shm", -1)) {
      CloseHandle(file); return 7;
    }
  }
  /* The held handle is the only one, so closing it removes the file. */
  FILE_DISPOSITION_INFO disposition = { TRUE };
  if (!SetFileInformationByHandle(file, FileDispositionInfo, &disposition, sizeof disposition)) {
    DWORD error = GetLastError();
    CloseHandle(file); return fail_windows("unlink", error, 8);
  }
  if (!CloseHandle(file)) return fail_windows("close", GetLastError(), 8);
  if (remove_companion(argv[1], L"-wal") || remove_companion(argv[1], L"-shm")) return 8;
  puts("retired"); fflush(stdout);
  return 0;
}
#else
#include <errno.h>
#include <fcntl.h>
#include <libgen.h>
#include <limits.h>
#include <signal.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __APPLE__
#include <sys/mount.h>
#else
#include <sys/vfs.h>
#include <sys/syscall.h>
#endif

static int fail_errno(const char *step, int error, int status) {
  switch (error) {
    case EBUSY: return fail(step, "EBUSY", status);
    case EPERM: return fail(step, "EPERM", status);
    case EACCES: return fail(step, "EACCES", status);
    case ENOENT: return fail(step, "ENOENT", status);
    case EROFS: return fail(step, "EROFS", status);
    case EIO: return fail(step, "EIO", status);
    case ENOSPC: return fail(step, "ENOSPC", status);
    case EINVAL: return fail(step, "EINVAL", status);
    default: return fail(step, "other", status);
  }
}

/* Returns 1 for "retire <bytes>", storing the WAL size the caller absorbed. */
static int read_command(unsigned long long *wal) {
  char line[64];
  const char *p = line + 7;
  if (!fgets(line, sizeof line, stdin) || strncmp(line, "retire ", 7) != 0) return 0;
  if (*p < '0' || *p > '9') return 0;
  *wal = 0;
  for (; *p >= '0' && *p <= '9'; p++) {
    if (*wal > (~0ULL - 9) / 10) return 0;
    *wal = *wal * 10 + (unsigned long long)(*p - '0');
  }
  /* Sizes are compared as signed file offsets, where a negative one would mean "any size". */
  if (*wal > 0x7fffffffffffffffULL) return 0;
  return strcmp(p, "\n") == 0 || strcmp(p, "\r\n") == 0;
}

/* 1 when absent or acceptable (size < 0: any size), 0 when it blocks removal. */
static int companion_ok(const char *main, const char *suffix, long long size) {
  char name[PATH_MAX];
  struct stat info;
  if (snprintf(name, sizeof name, "%s%s", main, suffix) >= (int)sizeof name) return 0;
  if (lstat(name, &info) != 0) return errno == ENOENT;
  return S_ISREG(info.st_mode) && (size < 0 || (long long)info.st_size == size);
}

static int remove_companion(const char *main, const char *suffix) {
  char name[PATH_MAX];
  if (snprintf(name, sizeof name, "%s%s", main, suffix) >= (int)sizeof name) {
    return fail("unlink", "other", 8);
  }
  if (unlink(name) == 0 || errno == ENOENT) return 0;
  return fail_errno("unlink", errno, 8);
}

static int sync_directory(const char *main) {
#ifdef ORCA_JOURNAL_TEST_FAULTS
  static unsigned long sync_calls = 0;
  const char *failure = getenv("ORCA_TEST_FAIL_SYNC_AT");
  if (failure && strtoul(failure, NULL, 10) == ++sync_calls) return fail("sync", "EIO", 8);
#endif
  char copy[PATH_MAX];
  if (snprintf(copy, sizeof copy, "%s", main) >= (int)sizeof copy) return fail("sync", "other", 8);
  int dir = open(dirname(copy), O_RDONLY | O_CLOEXEC);
  if (dir < 0) return fail_errno("sync", errno, 8);
#ifdef __APPLE__
  int synced = fcntl(dir, F_FULLFSYNC) == 0 || fsync(dir) == 0;
#else
  int synced = fsync(dir) == 0;
#endif
  int sync_error = synced ? 0 : errno;
  if (close(dir) != 0) return fail_errno("close", errno, 8);
  return synced ? 0 : fail_errno("sync", sync_error, 8);
}

/* Reserve coordination state even through case and trailing-dot aliases. */
static int contains_coordination_folder(const char *path) {
  const char *part = path;
  const char *cursor = path;
  const char *reserved = ".orca-coordination";
  size_t reserved_len = strlen(reserved);
  for (;;) {
    if (*cursor == '/' || *cursor == '\0') {
      const char *end = cursor;
      while (end > part && (end[-1] == '.' || end[-1] == ' ')) end--;
      if ((size_t)(end - part) == reserved_len && strncasecmp(part, reserved, reserved_len) == 0) return 1;
      if (*cursor == '\0') return 0;
      part = cursor + 1;
    }
    cursor++;
  }
}

/* Pin the canonical parent so a later symlink swap cannot redirect a move. */
static int guarded_parent(const char *path, char *name, size_t name_size) {
  char path_for_dir[PATH_MAX], path_for_name[PATH_MAX], canonical[PATH_MAX];
  if (snprintf(path_for_dir, sizeof path_for_dir, "%s", path) >= (int)sizeof path_for_dir ||
      snprintf(path_for_name, sizeof path_for_name, "%s", path) >= (int)sizeof path_for_name ||
      !realpath(dirname(path_for_dir), canonical) || contains_coordination_folder(canonical)) return -1;
  const char *leaf = basename(path_for_name);
  if (!*leaf || strcmp(leaf, ".") == 0 || strcmp(leaf, "..") == 0 ||
      snprintf(name, name_size, "%s", leaf) >= (int)name_size) return -1;
  int directory = open(canonical, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (directory < 0) return -1;
  struct stat opened, named;
  if (fstat(directory, &opened) || lstat(canonical, &named) || !S_ISDIR(opened.st_mode) ||
      !S_ISDIR(named.st_mode) || opened.st_dev != named.st_dev || opened.st_ino != named.st_ino) {
    close(directory); return -1;
  }
  return directory;
}

static int sync_guarded_parent(int fd) {
#ifdef __APPLE__
  return fcntl(fd, F_FULLFSYNC) == 0 || fsync(fd) == 0 ? 0 : -1;
#else
  return fsync(fd);
#endif
}

#ifdef ORCA_JOURNAL_TEST_FAULTS
static int pause_guarded(const char *point) {
  const char *path = getenv("ORCA_TEST_GUARDED_PAUSE_FILE");
  const char *requested = getenv("ORCA_TEST_GUARDED_PAUSE_POINT");
  if (!path || strcmp(requested ? requested : "before", point) != 0) return 0;
  int pause_fd = open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (pause_fd < 0) return 1;
  int failed = dprintf(pause_fd, "%ld\n", (long)getpid()) < 0 || fsync(pause_fd);
  if (close(pause_fd)) failed = 1;
  if (failed) return 1;
  return raise(SIGSTOP) != 0;
}
#endif

/* This process owns the lock until the syscall and directory sync complete. */
static int guarded_rename(int argc, char **argv) {
  int invalidating = strcmp(argv[1], "--guarded-invalidate") == 0;
  if (argc != 10 || strlen(argv[4]) != 64 ||
      (strcmp(argv[9], "forward") != 0 && strcmp(argv[9], "rollback") != 0)) return 2;
  if (strchr(argv[5], '\n') || strchr(argv[6], '\n')) return 2;
  if (!invalidating && (contains_coordination_folder(argv[5]) || contains_coordination_folder(argv[6])))
    return fail("identity", "reserved", 4);
  for (const char *p = argv[4]; *p; p++) {
    if (!((*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f'))) return 2;
  }
  for (const char *p = argv[7]; *p; p++) if (*p < '0' || *p > '9') return 2;
  for (const char *p = argv[8]; *p; p++) if (*p < '0' || *p > '9') return 2;
  char *end = NULL;
  unsigned long long device = strtoull(argv[7], &end, 10);
  if (!*argv[7] || *end) return 2;
  unsigned long long inode = strtoull(argv[8], &end, 10);
  if (!*argv[8] || *end || !inode) return 2;
  char lock_parent[PATH_MAX], marker_parent[PATH_MAX], lock_real[PATH_MAX], marker_real[PATH_MAX];
  if (snprintf(lock_parent, sizeof lock_parent, "%s", argv[2]) >= (int)sizeof lock_parent ||
      snprintf(marker_parent, sizeof marker_parent, "%s", argv[3]) >= (int)sizeof marker_parent ||
      !realpath(dirname(lock_parent), lock_real) || !realpath(dirname(marker_parent), marker_real) ||
      strcmp(lock_real, marker_real) != 0) return fail("identity", "changed", 4);
  struct stat parent;
  if (lstat(lock_real, &parent) || !S_ISDIR(parent.st_mode) || parent.st_uid != geteuid() ||
      (parent.st_mode & 077)) return fail("identity", "changed", 4);
  int fd = open(argv[2], O_RDWR | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0) return fail_errno("open", errno, 3);
  struct stat info, named, source;
  struct statfs volume;
  int local = 0;
  if (fstatfs(fd, &volume) || fstat(fd, &info) || lstat(argv[2], &named)) {
    int error = errno; close(fd); return fail_errno("stat", error, 3);
  }
#ifdef __APPLE__
  local = strcmp(volume.f_fstypename, "apfs") == 0 || strcmp(volume.f_fstypename, "hfs") == 0;
#else
  local = volume.f_type == 0xef53 || volume.f_type == 0x58465342 ||
          volume.f_type == 0x9123683e || volume.f_type == 0x2fc12fc1;
#endif
  if (!local || !S_ISREG(info.st_mode) || info.st_nlink != 1 || info.st_uid != geteuid() ||
      (info.st_mode & 077) || info.st_dev != named.st_dev || info.st_ino != named.st_ino) {
    close(fd); return fail("lock", "unsupported", 4);
  }
  struct flock lock = {0};
  lock.l_type = F_WRLCK; lock.l_whence = SEEK_SET; lock.l_start = 0x40000000; lock.l_len = 512;
  if (fcntl(fd, F_SETLK, &lock)) {
    int error = errno; close(fd); return fail_errno("lock", error == EAGAIN ? EBUSY : error, 6);
  }
  puts("locked"); fflush(stdout);
#ifdef ORCA_JOURNAL_TEST_FAULTS
  if (!invalidating && pause_guarded("before")) { close(fd); return fail("pause", "other", 8); }
#endif
  char line[16];
  if (!fgets(line, sizeof line, stdin) || strcmp(line, "commit\n") != 0) {
    close(fd); return fail("commit", "missing", 8);
  }
  int marker = open(argv[3], O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  char token[2 * PATH_MAX + 256], expected[2 * PATH_MAX + 256];
  int expected_len = snprintf(expected, sizeof expected, "%s\n%s\n%s\n%s\n%s\n%s\n",
                              argv[4], argv[5], argv[6], argv[7], argv[8], argv[9]);
  if (expected_len < 0 || (size_t)expected_len >= sizeof expected) { close(fd); return 2; }
  struct stat marker_info, marker_named;
  if (marker < 0 || fstat(marker, &marker_info) || lstat(argv[3], &marker_named) ||
      !S_ISREG(marker_info.st_mode) || marker_info.st_nlink != 1 || marker_info.st_uid != geteuid() ||
      (marker_info.st_mode & 077) || marker_info.st_dev != marker_named.st_dev ||
      marker_info.st_ino != marker_named.st_ino ||
      (marker_info.st_dev == info.st_dev && marker_info.st_ino == info.st_ino) ||
      marker_info.st_size < 0 || (size_t)marker_info.st_size >= sizeof token) {
    if (marker >= 0) close(marker);
    close(fd); return fail("identity", "changed", 4);
  }
  ssize_t length = read(marker, token, sizeof token);
  close(marker);
  if (lstat(argv[2], &named) || named.st_dev != info.st_dev || named.st_ino != info.st_ino ||
      named.st_nlink != 1) { close(fd); return fail("identity", "changed", 4); }
  if (invalidating && marker_info.st_size == 8 && length == 8 && memcmp(token, "invalid\n", 8) == 0) {
    if (sync_directory(argv[3])) { close(fd); return 8; }
    if (puts("invalidated") == EOF || fflush(stdout) == EOF) { close(fd); return 8; }
    return close(fd) == 0 ? 0 : 5;
  }
  if (length != expected_len || marker_info.st_size != expected_len ||
      memcmp(token, expected, (size_t)expected_len) != 0 ||
      lstat(argv[2], &named) || named.st_dev != info.st_dev || named.st_ino != info.st_ino ||
      named.st_nlink != 1) {
    close(fd); return fail("identity", "changed", 4);
  }
  if (invalidating) {
    char temporary[PATH_MAX];
    if (snprintf(temporary, sizeof temporary, "%s.invalidate.%ld", argv[3], (long)getpid()) >=
        (int)sizeof temporary || sync_directory(argv[3])) { close(fd); return 8; }
    int staged = open(temporary, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (staged < 0) { int error = errno; close(fd); return fail_errno("open", error, 8); }
    int written = write(staged, "invalid\n", 8) == 8 && fsync(staged) == 0;
    int staged_close = close(staged);
    if (!written || staged_close || lstat(argv[3], &marker_named) ||
        marker_info.st_dev != marker_named.st_dev || marker_info.st_ino != marker_named.st_ino ||
        marker_named.st_nlink != 1 || rename(temporary, argv[3]) != 0 || sync_directory(argv[3])) {
      close(fd); return fail("invalidate", "other", 8);
    }
    if (puts("invalidated") == EOF || fflush(stdout) == EOF) { close(fd); return 8; }
    return close(fd) == 0 ? 0 : 5;
  }
  char source_name[PATH_MAX], target_name[PATH_MAX];
  int source_parent = guarded_parent(argv[5], source_name, sizeof source_name);
  int target_parent = guarded_parent(argv[6], target_name, sizeof target_name);
  if (source_parent < 0 || target_parent < 0) {
    if (source_parent >= 0) close(source_parent);
    if (target_parent >= 0) close(target_parent);
    close(fd); return fail("identity", "changed", 4);
  }
  if (fstatat(source_parent, source_name, &source, AT_SYMLINK_NOFOLLOW) || !S_ISDIR(source.st_mode) ||
      (unsigned long long)source.st_dev != device || (unsigned long long)source.st_ino != inode) {
    close(source_parent); close(target_parent); close(fd); return fail("identity", "changed", 4);
  }
  if (sync_guarded_parent(source_parent) || sync_guarded_parent(target_parent)) {
    close(source_parent); close(target_parent); close(fd); return fail("sync", "other", 8);
  }
  int result;
#ifdef __APPLE__
  result = renameatx_np(source_parent, source_name, target_parent, target_name, RENAME_EXCL);
#elif defined(SYS_renameat2)
  result = (int)syscall(SYS_renameat2, source_parent, source_name, target_parent, target_name, 1U);
#else
  close(source_parent); close(target_parent); close(fd); return fail("rename", "unsupported", 4);
#endif
  if (result != 0) {
    int error = errno; close(source_parent); close(target_parent); close(fd);
    return error == EEXIST || error == ENOTEMPTY ? fail("rename", "EEXIST", 9) : fail_errno("rename", error, 8);
  }
  if (sync_guarded_parent(source_parent) || sync_guarded_parent(target_parent)) {
    close(source_parent); close(target_parent); close(fd); return fail("sync", "other", 8);
  }
  if (fstatat(target_parent, target_name, &source, AT_SYMLINK_NOFOLLOW) || !S_ISDIR(source.st_mode) ||
      (unsigned long long)source.st_dev != device || (unsigned long long)source.st_ino != inode) {
    close(source_parent); close(target_parent); close(fd); return fail("identity", "changed", 4);
  }
#ifdef ORCA_JOURNAL_TEST_FAULTS
  if (pause_guarded("after")) {
    close(source_parent); close(target_parent); close(fd); return fail("pause", "other", 8);
  }
#endif
  close(source_parent); close(target_parent);
  if (puts("moved") == EOF || fflush(stdout) == EOF) { close(fd); return 8; }
  return close(fd) == 0 ? 0 : 5;
}

int main(int argc, char **argv) {
  if (argc > 1 && (strcmp(argv[1], "--guarded-rename") == 0 ||
                   strcmp(argv[1], "--guarded-invalidate") == 0)) return guarded_rename(argc, argv);
  if (argc == 4 && strcmp(argv[1], "--rename-no-replace") == 0) {
    int result;
#ifdef __APPLE__
    result = renamex_np(argv[2], argv[3], RENAME_EXCL);
#elif defined(SYS_renameat2)
    result = (int)syscall(SYS_renameat2, AT_FDCWD, argv[2], AT_FDCWD, argv[3], 1U);
#else
    return fail("rename", "unsupported", 4);
#endif
    if (result == 0) return 0;
    if (errno == EEXIST || errno == ENOTEMPTY) return fail("rename", "EEXIST", 9);
    return fail_errno("rename", errno, 8);
  }
  if (argc != 2 && argc != 3) return 2;
  int check = argc == 3 && strcmp(argv[2], "--check") == 0;
  if (argc == 3 && !check) return 2;
  int fd = open(argv[1], (check ? O_RDONLY : O_RDWR) | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0) return fail_errno("open", errno, 3);
  struct stat info, named;
  struct statfs volume;
  int local = 0;
  if (fstatfs(fd, &volume) != 0) {
    int error = errno;
    close(fd); return fail_errno("stat", error, 3);
  }
  {
#ifdef __APPLE__
    local = strcmp(volume.f_fstypename, "apfs") == 0 || strcmp(volume.f_fstypename, "hfs") == 0;
#else
    local = volume.f_type == 0xef53 || volume.f_type == 0x58465342 ||
            volume.f_type == 0x9123683e || volume.f_type == 0x2fc12fc1;
#endif
  }
  /* SQLite's pending, reserved and shared bytes: no connection can read or write while held. */
  struct flock lock = {0};
  lock.l_type = F_WRLCK; lock.l_whence = SEEK_SET;
  lock.l_start = 0x40000000; lock.l_len = 512;
  if (fstat(fd, &info) || lstat(argv[1], &named)) {
    int error = errno;
    close(fd); return fail_errno("stat", error, 3);
  }
  if (!local || !S_ISREG(info.st_mode) || info.st_nlink != 1 ||
      info.st_dev != named.st_dev || info.st_ino != named.st_ino) {
    close(fd); return 4;
  }
  if (check) {
    puts("eligible"); fflush(stdout);
    return close(fd) == 0 ? 0 : 5;
  }
  if (fcntl(fd, F_SETLK, &lock)) {
    int error = errno;
    close(fd); return fail_errno("lock", error == EAGAIN ? EBUSY : error, 6);
  }
  if (lstat(argv[1], &named) || info.st_dev != named.st_dev || info.st_ino != named.st_ino) {
    close(fd); return 4;
  }
  puts("locked"); fflush(stdout);
  unsigned long long wal = 0;
  if (!read_command(&wal)) {
    return close(fd) == 0 ? 0 : 5;
  }
  /* Still holding the lock: the path must name the locked file, with nothing pending beside it. */
  if (lstat(argv[1], &named) || info.st_dev != named.st_dev || info.st_ino != named.st_ino) {
    close(fd); return 4;
  }
  if (!companion_ok(argv[1], "-wal", (long long)wal) || !companion_ok(argv[1], "-shm", -1)) {
    close(fd); return 7;
  }
  /* A rollback journal of any size means an interrupted transaction: keep everything. */
  {
    char rollback[PATH_MAX];
    struct stat ignored;
    if (snprintf(rollback, sizeof rollback, "%s-journal", argv[1]) >= (int)sizeof rollback ||
        lstat(rollback, &ignored) == 0 || errno != ENOENT) {
      close(fd); return 7;
    }
  }
  if (unlink(argv[1]) != 0) {
    int error = errno;
    close(fd); return fail_errno("unlink", error, 8);
  }
  if (remove_companion(argv[1], "-wal") || remove_companion(argv[1], "-shm") ||
      sync_directory(argv[1])) {
    close(fd); return 8;
  }
  puts("retired"); fflush(stdout);
  return close(fd) == 0 ? 0 : fail_errno("close", errno, 5);
}
#endif
