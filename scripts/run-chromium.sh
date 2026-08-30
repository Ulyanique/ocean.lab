#!/bin/bash
# LD_PRELOAD wrapper for running chromium without NSS libraries
# This is needed for @sparticuz/chromium in environments without NSS

# Create stub libraries if they don't exist
STUB_DIR="/tmp/chromium-stubs"
mkdir -p "$STUB_DIR"

# Build stub NSS library if not exists
if [ ! -f "$STUB_DIR/libstubnss.so" ]; then
    cat > "$STUB_DIR/stubify.c" << 'STUBEOF'
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dlfcn.h>

#define SECSuccess 0
typedef int SECStatus;

int NSS_InitReadWrite(const char *configdir) { return 0; }
int NSS_NoDB_Init(const char *configdir) { return 0; }
int NSS_VersionCheck(const char *importedVersion) { return 1; }
void NSS_SetAlgorithmPolicy(unsigned long alg, unsigned long policy, unsigned int flags) {}
void *CERT_GetDefaultCertDB(void) { return NULL; }
void *PK11_GetInternalKeySlot(void) { return NULL; }
int PK11_IsInternalKeySlot(void *slot) { return 1; }
int PK11_IsPresent(void *slot) { return 0; }
int PK11_HasRootCerts(void) { return 1; }
void PK11_FreeSlot(void *slot) {}
void *PK11_ReferenceSlot(void *slot) { return slot; }
const char *PK11_GetTokenName(void *slot) { return ""; }
int PK11_NeedUserInit(void *slot) { return 0; }
void PK11_InitPin(void *slot, void *opts, const char *pin) {}
void PK11_SetPasswordFunc(void *func) {}
void *PK11_ListCerts(void *list, void *wincx) { return NULL; }
void *PK11_GetModule(void *mp) { return NULL; }
void *PK11_GetNextGenericObject(void *obj, void *type, void *op, void *cx) { return NULL; }
SECStatus PK11_ReadRawAttribute(void *obj, void *type, void *attr) { return SECSuccess; }
int PK11_HasAttributeSet(void *slot, int attr, void *val) { return 0; }
void *CERT_CreateSubjectCertList(void *arena, void *cert, void *nickname) { return NULL; }
void CERT_DestroyCertList(void *list) {}
void CERT_DestroyCertificate(void *cert) {}
void *CERT_DupCertificate(void *cert) { return cert; }
void *CERT_FindCertByDERCert(void *db, void *derCert) { return NULL; }
void *CERT_GetCertTrust(void *cert, void *ctx) { return NULL; }
int CERT_IsUserCert(void *cert) { return 0; }
void *PK11_FindCertInSlot(void *slot, void *nickname, void *wincx) { return NULL; }
void *PK11_FindGenericObjects(void *slot, void *objclass, void *wincx) { return NULL; }
void PK11_DestroyGenericObjects(void *obj) {}
typedef long long PRTime;
PRTime PR_Now(void) { return 0; }
void PR_SetError(int err, int level) {}
int PR_GetError(void) { return 0; }
int PR_GetErrorTextLength(void) { return 0; }
char *PR_GetErrorText(int maxErrorTextLength) { return ""; }
void *PR_NewLogModule(const char *name) { return NULL; }
char *PL_Base64Decode(const char *src, int len, char *dest) { return dest; }
char *PL_Base64Encode(const char *src, int len, char *dest) { return dest; }
STUBEOF

    gcc -shared -fPIC -o "$STUB_DIR/libstubnss.so" "$STUB_DIR/stubify.c" -ldl 2>/dev/null
fi

# Run chromium with LD_PRELOAD
export LD_LIBRARY_PATH="$STUB_DIR:$LD_LIBRARY_PATH"
export LD_PRELOAD="$STUB_DIR/libstubnss.so"

exec "$@"
