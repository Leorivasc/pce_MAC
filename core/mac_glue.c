/*
 * pce_mac - PCE's Macintosh Plus core as a library
 *
 * Replaces PCE's src/arch/macplus/main.c (which is not linked): it builds the
 * machine from a configuration text and exposes a small API for JS: stepping
 * by exact clock cycles or video frames, video, audio, input, messages and
 * state. There is no main loop and no dependency on SDL or on the real clock.
 * The reference for every function is implementation/CORE_API.md.
 *
 * PCE code is Copyright (C) Hampa Hug. This file is distributed under the
 * GNU GPL version 2, like PCE.
 */

#include <stdio.h>
#include <stdint.h>
#include <stdarg.h>
#include <string.h>
#include <time.h>

#include <emscripten.h>

#include <config.h>

#include <arch/macplus/main.h>
#include <arch/macplus/macplus.h>
#include <arch/macplus/msg.h>
#include <arch/macplus/iwm.h>
#include <arch/macplus/iwm-io.h>

#include <cpu/e68000/e68000.h>
#include <devices/memory.h>
#include <drivers/block/block.h>
#include <drivers/sound/sound.h>
#include <drivers/video/terminal.h>
#include <lib/log.h>
#include <lib/monitor.h>
#include <lib/msgdsk.h>
#include <lib/path.h>
#include <lib/sysdep.h>
#include <libini/libini.h>


/* Version of this interface. It changes when a function is added or changes. */
#define GLUE_VERSION 2

/* Safety limit for pce_mac_step_frame: two frames' worth of clocks (130 240 each). */
#define GLUE_GUARD_CYCLES 300000ULL


/* Symbols that PCE expects to find in main.c */
int         par_verbose = 0;
const char  *par_terminal = NULL;
unsigned    par_disk_boot = 0;
macplus_t   *par_sim = NULL;
unsigned    par_sig_int = 0;
monitor_t   par_mon;
ini_sct_t   *par_cfg = NULL;

void sim_stop (void)
{
	if (par_sim != NULL) {
		par_sim->brk = PCE_BRK_STOP;
	}
}

void mac_stop (macplus_t *sim)
{
	sim_stop();
}

void mac_log_deb (const char *msg, ...)
{
	va_list       va;
	unsigned long pc;

	pc = (par_sim != NULL) ? e68_get_last_pc (par_sim->cpu, 0) : 0;

	pce_log (MSG_DEB, "[%06lX] ", pc & 0xffffff);

	va_start (va, msg);
	pce_log_va (MSG_DEB, msg, va);
	va_end (va);
}


/*
 * Wall clock. The Mac's RTC reads the host's time(). For deterministic runs an
 * initial time can be fixed with pce_mac_set_time(); from then on the time
 * advances only with emulated time. A negative value goes back to the real time.
 * The link step uses --wrap=time (see scripts/build-core.sh).
 */
static int    wall_fixed = 0;
static double wall_base = 0.0;

time_t __real_time (time_t *t);

time_t __wrap_time (time_t *t)
{
	time_t val;

	if (wall_fixed) {
		val = (time_t) wall_base;

		if (par_sim != NULL) {
			val = (time_t) (wall_base + (double) par_sim->clk_cnt / MAC_CPU_CLOCK);
		}

		if (t != NULL) {
			*t = val;
		}

		return (val);
	}

	return (__real_time (t));
}

EMSCRIPTEN_KEEPALIVE
void pce_mac_set_time (double secs)
{
	wall_fixed = (secs >= 0.0);
	wall_base = secs;
}


/*
 * Audio queue. The Mac's sound hardware gives 370 samples per video frame
 * (22 255 Hz); PCE delivers them at every vertical blank and stops while the
 * sound is silent. The queue follows emulated time: at the end of every step it
 * is padded with zeros up to clk * rate / clock. When the speaker turns on, PCE
 * first writes 4096 samples of silence (a latency buffer for real devices);
 * samples that would run more than AUDIO_SLACK ahead of emulated time are
 * dropped, so they do not add latency.
 */
#define AUDIO_MAX   65536
#define AUDIO_RATE  22255
#define AUDIO_SLACK 1024

static int16_t            audio_buf[AUDIO_MAX];
static unsigned           audio_cnt = 0;
static unsigned           audio_dropped = 0;
static unsigned long long audio_total = 0;

static
unsigned long long audio_expected (void)
{
	return (par_sim->clk_cnt * AUDIO_RATE / MAC_CPU_CLOCK);
}

static
void audio_push (int16_t val)
{
	if (audio_cnt < AUDIO_MAX) {
		audio_buf[audio_cnt++] = val;
	}
	else {
		audio_dropped += 1;
	}

	audio_total += 1;
}

static
void audio_sync (void)
{
	unsigned long long expected;

	expected = audio_expected();

	while (audio_total < expected) {
		audio_push (0);
	}
}

static
int audio_write (sound_drv_t *sdrv, const uint16_t *buf, unsigned cnt)
{
	unsigned           i;
	unsigned long long limit;

	limit = audio_expected() + AUDIO_SLACK;

	/* Samples are UNSIGNED 16-bit with silence at 0x8000; converted to signed int16. */
	for (i = 0; i < cnt; i++) {
		if (audio_total >= limit) {
			break;
		}

		audio_push ((int16_t) (buf[i] ^ 0x8000));
	}

	return (0);
}


/*
 * Frame counter. PCE's Mac video has no frame counter: it signals the vertical
 * blank through a callback. The glue puts itself in front of that callback and
 * counts the rising edges.
 */
static unsigned frame_count = 0;
static unsigned char vbi_last = 0;
static void *vbi_ext = NULL;
static void (*vbi_fct) (void *ext, unsigned char val) = NULL;

static
void glue_vbi (void *ext, unsigned char val)
{
	if (val && !vbi_last) {
		frame_count += 1;
	}

	vbi_last = val;

	if (vbi_fct != NULL) {
		vbi_fct (vbi_ext, val);
	}
}


static char hash_str[17];


EMSCRIPTEN_KEEPALIVE
int pce_mac_version (void)
{
	return (GLUE_VERSION);
}

/*
 * Creates the machine. cfg is PCE's configuration text (libini format), as
 * built by core/mac_config.js. Returns 0 on success, 1 if a machine already
 * exists, 2 if the text cannot be parsed, 3 if the machine cannot be created.
 */
EMSCRIPTEN_KEEPALIVE
int pce_mac_init (const char *cfg)
{
	ini_sct_t *sct;

	if (par_sim != NULL) {
		return (1);
	}

	pce_log_init();
	pce_log_add_fp (stderr, 0, MSG_INF);

	par_cfg = ini_sct_new (NULL);

	if ((par_cfg == NULL) || ini_read_str (par_cfg, cfg)) {
		return (2);
	}

	sct = ini_next_sct (par_cfg, NULL, "macplus");

	if (sct == NULL) {
		sct = par_cfg;
	}

	pce_path_ini (sct);

	par_sim = mac_new (sct);

	if (par_sim == NULL) {
		return (3);
	}

	/* Audio goes to our queue instead of to a device ("null" driver in the config). */
	if (par_sim->sound.drv != NULL) {
		par_sim->sound.drv->write = audio_write;
	}

	vbi_ext = par_sim->video->vbi_ext;
	vbi_fct = par_sim->video->set_vbi;
	par_sim->video->vbi_ext = NULL;
	par_sim->video->set_vbi = glue_vbi;

	mac_reset (par_sim);

	return (0);
}

/* Reset (as the reset switch): RAM is kept. */
EMSCRIPTEN_KEEPALIVE
void pce_mac_reset (void)
{
	mac_reset (par_sim);
}

/* Advances at least n clock cycles (7 833 600 per second). Returns 1 if the machine stopped. */
EMSCRIPTEN_KEEPALIVE
int pce_mac_step_cycles (double n)
{
	unsigned long long end;

	end = par_sim->clk_cnt + (unsigned long long) n;

	while (par_sim->clk_cnt < end) {
		mac_clock (par_sim, 0);

		if (par_sim->brk) {
			audio_sync();
			return (1);
		}
	}

	audio_sync();

	return (0);
}

/*
 * Advances until the next vertical blank. Returns 0 if a frame completed, 1 if
 * the machine stopped, -1 if no frame completed within the safety limit.
 */
EMSCRIPTEN_KEEPALIVE
int pce_mac_step_frame (void)
{
	unsigned           frame;
	unsigned long long end;

	frame = frame_count;
	end = par_sim->clk_cnt + GLUE_GUARD_CYCLES;

	while (par_sim->clk_cnt < end) {
		mac_clock (par_sim, 0);

		if (par_sim->brk) {
			audio_sync();
			return (1);
		}

		if (frame_count != frame) {
			audio_sync();
			return (0);
		}
	}

	audio_sync();

	return (-1);
}

EMSCRIPTEN_KEEPALIVE
double pce_mac_clock_count (void)
{
	return ((double) par_sim->clk_cnt);
}

EMSCRIPTEN_KEEPALIVE
unsigned pce_mac_frame_count (void)
{
	return (frame_count);
}


/* Video: RGB buffer, 3 bytes per pixel, with the current width and height (512 x 342). */
EMSCRIPTEN_KEEPALIVE
const unsigned char *pce_mac_video_buf (void)
{
	return (par_sim->trm->buf);
}

EMSCRIPTEN_KEEPALIVE
unsigned pce_mac_video_width (void)
{
	return (par_sim->trm->w);
}

EMSCRIPTEN_KEEPALIVE
unsigned pce_mac_video_height (void)
{
	return (par_sim->trm->h);
}


/* Audio: samples pending since the last call to pce_mac_audio_clear. */
EMSCRIPTEN_KEEPALIVE
const int16_t *pce_mac_audio_buf (void)
{
	return (audio_buf);
}

EMSCRIPTEN_KEEPALIVE
unsigned pce_mac_audio_count (void)
{
	return (audio_cnt);
}

EMSCRIPTEN_KEEPALIVE
double pce_mac_audio_total (void)
{
	return ((double) audio_total);
}

EMSCRIPTEN_KEEPALIVE
unsigned pce_mac_audio_rate (void)
{
	return (AUDIO_RATE);
}

EMSCRIPTEN_KEEPALIVE
unsigned pce_mac_audio_dropped (void)
{
	return (audio_dropped);
}

EMSCRIPTEN_KEEPALIVE
void pce_mac_audio_clear (void)
{
	audio_cnt = 0;
}


/* Input. event: 1 = press, 2 = release; key: pce_key_t code. */
EMSCRIPTEN_KEEPALIVE
void pce_mac_key (unsigned event, unsigned key)
{
	trm_set_key (par_sim->trm, event, (pce_key_t) key);
}

/* Relative mouse motion and button (bit 0). The Mac has one button. */
EMSCRIPTEN_KEEPALIVE
void pce_mac_mouse (int dx, int dy, unsigned buttons)
{
	trm_set_mouse (par_sim->trm, dx, dy, buttons);
}

/* Key code from its PCE name. Returns 0 (PCE_KEY_NONE) if the name does not exist. */
EMSCRIPTEN_KEEPALIVE
unsigned pce_mac_key_from_name (const char *name)
{
	return ((unsigned) pce_key_from_string (name));
}


/* Sends a PCE message (see PCE's macplus msg.c). Returns 0 on success. */
EMSCRIPTEN_KEEPALIVE
int pce_mac_msg (const char *msg, const char *val)
{
	return (mac_set_msg (par_sim, msg, (val != NULL) ? val : ""));
}


/*
 * Floppies. drive: 0 (internal) or 1 (external). The IWM keeps a GCR copy of the
 * floppy in memory. It writes the copy back to PCE's disk when the floppy is
 * ejected (by the Mac or by the host), and PCE's disk writes its file on "commit".
 * A floppy that the Mac ejected stays in PCE's disk list until the host takes it
 * away (pce_mac_disk_eject) or inserts another one, so the host can still save it.
 *
 * PCE's "commit" writes the file even when nothing changed. The glue sees every
 * write-back from the IWM to PCE's disk (link step: --wrap=iwm_drv_save) and
 * commits only when there was one, so an unchanged floppy keeps its file as it was.
 */
static char glue_unsaved[MAC_IWM_DRIVES];

int __real_iwm_drv_save (mac_iwm_drive_t *drv);

int __wrap_iwm_drv_save (mac_iwm_drive_t *drv)
{
	int r;

	r = __real_iwm_drv_save (drv);

	if ((r == 0) && (drv->drive < MAC_IWM_DRIVES)) {
		glue_unsaved[drv->drive] = 1;
	}

	return (r);
}

static
mac_iwm_drive_t *glue_drive (unsigned drive)
{
	if ((par_sim == NULL) || (drive > 1)) {
		return (NULL);
	}

	return (&par_sim->iwm.drv[drive]);
}

/* Removes the floppy of a drive from PCE's disk list (its file is written if needed). */
static
void glue_disk_remove (mac_iwm_drive_t *drv)
{
	disk_t *dsk;

	if (drv->disk_inserted) {
		mac_iwm_flush_disk (&par_sim->iwm, drv->diskid);
	}

	if ((dsk = dsks_get_disk (par_sim->dsks, drv->diskid)) != NULL) {
		if (glue_unsaved[drv->drive]) {
			dsk_commit (dsk);
		}

		dsks_rmv_disk (par_sim->dsks, dsk);
		dsk_del (dsk);
	}

	glue_unsaved[drv->drive] = 0;
}

/*
 * Inserts the image file path into an empty drive; the Mac sees it at once.
 * Returns 0 if inserted, 1 for an unknown drive, 2 if the drive has a floppy,
 * 3 if the file cannot be opened or is not a floppy the IWM can use.
 */
EMSCRIPTEN_KEEPALIVE
int pce_mac_disk_insert (unsigned drive, const char *path)
{
	mac_iwm_drive_t *drv;

	if ((drv = glue_drive (drive)) == NULL) {
		return (1);
	}

	if (drv->disk_inserted) {
		return (2);
	}

	glue_disk_remove (drv);

	if (msg_dsk_emu_disk_insert (path, par_sim->dsks, drv->diskid)) {
		return (3);
	}

	mac_iwm_insert (&par_sim->iwm, drive);

	if (drv->disk_inserted == 0) {
		glue_disk_remove (drv);
		return (3);
	}

	return (0);
}

/*
 * The host takes the floppy out of the drive, also one that the Mac already
 * ejected. Changes are written to the file first. Returns 0 if a floppy was
 * taken out, 1 if there was none or the drive is unknown.
 */
EMSCRIPTEN_KEEPALIVE
int pce_mac_disk_eject (unsigned drive)
{
	mac_iwm_drive_t *drv;

	if ((drv = glue_drive (drive)) == NULL) {
		return (1);
	}

	if (!drv->disk_inserted && (dsks_get_disk (par_sim->dsks, drv->diskid) == NULL)) {
		return (1);
	}

	glue_disk_remove (drv);

	return (0);
}

/*
 * Writes the Mac's changes to the floppy's file now, without ejecting it, so that
 * the host can read the file. Returns 0 if saved (or nothing had changed), 1 if
 * there is no floppy or the save failed, 2 if the IWM is writing to this drive
 * (run some more emulated time and try again).
 */
EMSCRIPTEN_KEEPALIVE
int pce_mac_disk_flush (unsigned drive)
{
	mac_iwm_drive_t *drv;
	disk_t          *dsk;

	if ((drv = glue_drive (drive)) == NULL) {
		return (1);
	}

	if ((dsk = dsks_get_disk (par_sim->dsks, drv->diskid)) == NULL) {
		return (1);
	}

	if (par_sim->iwm.writing && (par_sim->iwm.curdrv == drv)) {
		return (2);
	}

	if (drv->dirty && (drv->img != NULL)) {
		if (iwm_drv_save (drv)) {
			return (1);
		}
	}

	if (glue_unsaved[drive]) {
		if (dsk_commit (dsk)) {
			return (1);
		}

		glue_unsaved[drive] = 0;
	}

	return (0);
}

/*
 * 1 if the floppy has changes that are not in its file yet: the Mac wrote to it
 * since the last flush. It stays 1 after the Mac ejects the floppy, until a flush.
 */
EMSCRIPTEN_KEEPALIVE
int pce_mac_disk_modified (unsigned drive)
{
	mac_iwm_drive_t *drv;

	drv = glue_drive (drive);

	return ((drv != NULL) && (drv->dirty || glue_unsaved[drive]));
}

/* 1 if the drive has a floppy. It goes to 0 when the Mac ejects it. */
EMSCRIPTEN_KEEPALIVE
int pce_mac_disk_inserted (unsigned drive)
{
	mac_iwm_drive_t *drv;

	drv = glue_drive (drive);

	return ((drv != NULL) && drv->disk_inserted);
}


/* State and debugging. */
EMSCRIPTEN_KEEPALIVE
unsigned pce_mac_peek8 (unsigned addr)
{
	return (mem_get_uint8 (par_sim->mem, addr));
}

EMSCRIPTEN_KEEPALIVE
void pce_mac_poke8 (unsigned addr, unsigned val)
{
	mem_set_uint8 (par_sim->mem, addr, val & 0xff);
}

/* A CPU register by name ("pc", "sr", "d0", "a7", ...). Unknown names give 0. */
EMSCRIPTEN_KEEPALIVE
double pce_mac_reg (const char *name)
{
	unsigned long val;

	if (e68_get_reg (par_sim->cpu, name, &val)) {
		return (0);
	}

	return ((double) (val & 0xffffffffUL));
}

static
uint64_t hash_bytes (uint64_t h, const unsigned char *p, unsigned long n)
{
	while (n-- > 0) {
		h ^= *p++;
		h *= 0x100000001b3ULL;
	}

	return (h);
}

/* FNV-1a of RAM, CPU registers, frame and clock counters and the video buffer. */
EMSCRIPTEN_KEEPALIVE
const char *pce_mac_state_hash (void)
{
	unsigned           i;
	uint64_t           h;
	uint32_t           regs[19];
	unsigned long long clk;
	terminal_t         *trm;

	h = 0xcbf29ce484222325ULL;

	h = hash_bytes (h, mem_blk_get_data (par_sim->ram), mem_blk_get_size (par_sim->ram));

	for (i = 0; i < 8; i++) {
		regs[i] = (uint32_t) e68_get_dreg32 (par_sim->cpu, i);
		regs[8 + i] = (uint32_t) e68_get_areg32 (par_sim->cpu, i);
	}

	regs[16] = (uint32_t) e68_get_pc (par_sim->cpu);
	regs[17] = (uint32_t) e68_get_sr (par_sim->cpu);
	regs[18] = frame_count;

	h = hash_bytes (h, (const unsigned char *) regs, sizeof (regs));

	clk = par_sim->clk_cnt;
	h = hash_bytes (h, (const unsigned char *) &clk, sizeof (clk));

	trm = par_sim->trm;

	if (trm->buf != NULL) {
		h = hash_bytes (h, trm->buf, 3UL * trm->w * trm->h);
	}

	snprintf (hash_str, sizeof (hash_str), "%016llx", (unsigned long long) h);

	return (hash_str);
}
