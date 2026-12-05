# reference/

Read-only material that the project copies from. Nothing here is built, served or
tested, and nothing here is edited.

## pce_ST/

A copy of pce_ST's source (the Atari ST emulator this project starts from) at commit
`a6b7805453fa3a33a6822e71ac83ee90c77fe49f` (2026-12-05), without `third_party/` (PCE is
in `../third_party/pce/`) and without `roms/` (EmuTOS is for the ST).

It is here so that PCE_MAC can be developed without the pce_ST repository. The plan
for what to copy, change or leave out is `../implementation/PORTING.md`; code copied
into the project is renamed to `PCE_MAC` / `pce_mac_` and keeps no reference to
pce_ST, `PCE_ST`, jsA8E or A8E (rules in `../CLAUDE.md`).

When the port is complete, this folder can be deleted (git history keeps it).
