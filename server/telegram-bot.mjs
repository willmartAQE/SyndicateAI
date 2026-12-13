import { Telegraf } from 'telegraf';
import Database from 'better-sqlite3';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!BOT_TOKEN) {
  console.warn('[Telegram Bot] TELEGRAM_BOT_TOKEN non trovato. Bot disabilitato.');
} else {
  console.log('[Telegram Bot] Token trovato. Inizializzazione in corso...');
  
  // FORZA IL PERCORSO CORRETTO DEL DATABASE DI FLY.IO
  const DB_PATH = process.env.DB_PATH || '/data/db.sqlite';
  console.log(`[Telegram Bot] Percorso database impostato su: ${DB_PATH}`);

  try {
    const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    console.log('[Telegram Bot] Database SQLite connesso con successo.');

    const bot = new Telegraf(BOT_TOKEN);

    // Rate limiting semplice
    const rateLimits = new Map();
    bot.use((ctx, next) => {
      const userId = ctx.from.id;
      const now = Date.now();
      const lastRequest = rateLimits.get(userId) || 0;
      if (now - lastRequest < 3000) return;
      rateLimits.set(userId, now);
      return next();
    });

    bot.command(['start', 'help'], (ctx) => {
      ctx.replyWithHTML(`<b>🟢 Syndicate AI Network Bot</b>\n\nUsa /status, /nodes, /economy o /settlements.`);
    });

    bot.command('status', (ctx) => {
      try {
        const cutoff = Date.now() - 300000;
        const stats = db.prepare(`
          SELECT COUNT(*) as node_count, COALESCE(SUM(estimated_tflops), 0) as total_tflops, COALESCE(SUM(gpu_vram_gb), 0) as total_vram
          FROM nodes WHERE last_heartbeat > ?
        `).get(cutoff);

        ctx.replyWithHTML(
          `<b>🟢 Syndicate AI Network Status</b>\n\n` +
          `🖥️ <b>Live Nodes:</b> ${stats.node_count}\n` +
          `⚡ <b>Total Power:</b> ${parseFloat(stats.total_tflops).toFixed(2)} TFLOPS\n` +
          `💾 <b>Total VRAM:</b> ${parseFloat(stats.total_vram).toFixed(1)} GB`
        );
      } catch (error