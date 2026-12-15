---
title: JVM / JAR Constant Deobfuscation (Oracle Replay)
domain: native
tags: [jvm, jar, java, minecraft, forge, fabric, mixin, obfuscation, javap, des, 常量加密, 反混淆, 字节码]
summary: Workflow to analyze obfuscated JAR/Forge mods with embedded constant decryptors via streaming zip inspection and headless JVM replay.
---

# JVM / JAR Constant Deobfuscation (Oracle Replay)

Applicable when a JAR / Java app / Minecraft mod embeds per-class constant decryption (e.g., DES/XOR over `long`/`String` constants) and uses case-colliding (`i`/`I`) or Unicode/emoji class names.

## 1. Fast Triage Signals (Stream ZIP — Never Extract to Disk on Windows/macOS!)

Case-insensitive filesystems silently overwrite colliding class names (`IiiI.class` vs `iIIi.class`). Always inspect via Python `zipfile`:

```bash
python3 -c "
import zipfile, sys
from collections import defaultdict
zf = zipfile.ZipFile(sys.argv[1])
lower = defaultdict(list)
crypto_hits = 0
for info in zf.infolist():
    lower[info.filename.lower()].append(info.filename)
    if info.filename.endswith('.class'):
        raw = zf.read(info)
        if b'DESKeySpec' in raw or b'IvParameterSpec' in raw:
            crypto_hits += 1
collisions = [v for v in lower.values() if len(v) > 1]
print(f'entries={len(zf.infolist())} case_collisions={len(collisions)} des_template_classes={crypto_hits}')
" target.jar
```

## 2. Dissect One Decryption Template With `javap`

Use JDK's built-in `javap` (zero external dependencies) to inspect `<clinit>` of a candidate obfuscated class:

```bash
javap -cp target.jar -c -p -v 'com.example.ObfClass' | head -n 160
```

Look for the 4-part constant decryption pattern:
1. **BOOT**: `ldc2_w A; ldc2_w B; MethodHandles.lookup().lookupClass(); invokestatic <boot>(JJ, Object) -> ctx`
2. **SELECT**: `ldc2_w S; invokeinterface ctx.next(J)J -> keyPart`
3. **XOR**: `ldc2_w X; lxor -> cipherKey`
4. **CIPHER**: `ldc2_w C` -> big-endian 8B -> `Cipher("DES/CBC/NoPadding", zeroIV)` -> plaintext `long`

## 3. Core Decision: Headless JVM Oracle Replay

Check `<boot>` bytecode first:
- **Zero environment dependency** (no `Random`, `nanoTime`, `getenv`, network, or native JNI) -> **do not re-implement complex PRNGs by hand**. Invoke the original `<boot>` + selector methods directly inside a tiny isolated headless Java harness (`java -cp .:target.jar OracleHarness ...`), then decrypt constants locally with standard crypto.
- **Validate one constant first**: Pick a single known constant (e.g., a float/int verified against decompiled usage) and confirm your single-site probe matches before running batch recovery.
- **Process in one JVM invocation**: Never spawn a new `java` process per call site; feed all `(bootA, bootB, selector)` tuples via stdin/file in one run.

## 4. Bytecode Parser Pitfalls (Save Debugging Hours)

If writing a Python `.class` constant-pool / bytecode extractor:
1. **Consume the `fields` table before `methods`**: Skipping fields silently misaligns method offsets and yields 0 matches.
2. **Double-check opcode bytes**: `lxor` is **`0x83`** (`0x85` is `i2l`, `0x94` is `lcmp`). A 1-byte typo causes misleading partial match rates.
3. **`tableswitch` (`0xaa`) & `lookupswitch` (`0xab`)**: Padding aligns to 4-byte boundary `base = (pc + 4) & ~3`; guard against malformed `lo > hi` to avoid infinite loops.
4. **`wide` (`0xc4`)**: Only `iinc` (`0x84`) is 6 bytes total; all other wide instructions are 4 bytes.
5. **Wrap per-method parsing in `try/except`**: One malformed method should not drop the whole class.
6. **`invokedynamic` (`indy`) lazy strings**: If `<clinit>` only registers ciphertext arrays into a table and decryption occurs lazily inside an `indy` bootstrap `(Lookup, MutableCallSite, String, Object[])` using caller-frame state, document it as a static boundary and switch to runtime observation instead of brute-forcing offline.
