import { Telegraf } from 'telegraf';
import Database from 'better-sqlite3';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!BOT_TOKEN) {
  console.warn('[Telegram Bot] TELEGRAM_BOT_TOKEN non trovato. Bot disabilitato.');
} else {
  console.log('[Telegram Bot] Token trovato. Inizializzazione in corso...');
  
  const DB_PATH = process.env.DB_PATH || '/data/db.sqlite';
  console.log(`[Telegram Bot] Percorso database impostato su: ${DB_PATH}`);

  try {
    const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    console.log('[Telegram Bot] Database SQLite connesso con successo.');

    const bot = new Telegraf(BOT_TOKEN);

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
      } catch (error) {
        console.error('[Telegram Bot] Errore query status:', error.message);
        ctx.reply('⚠️ Errore nel recupero dei dati.');
      }
    });

    bot.command('nodes', (ctx) => {
      try {
        const cutoff = Date.now() - 300000;
        const nodes = db.prepare(`
          SELECT name, tier, estimated_tflops, gpu_vram_gb FROM nodes
          WHERE last_heartbeat > ? ORDER BY estimated_tflops DESC LIMIT 5
        `).all(cutoff);

        if (nodes.length === 0) return ctx.reply('Nessun nodo attivo al momento.');

        let response = `<b>🏆 Top 5 Nodi Attivi</b>\n\n`;
        nodes.forEach((node, i) => {
          response += `${i + 1}. <b>${node.name}</b> [Tier ${node.tier}] - ⚡ ${parseFloat(node.estimated_tflops).toFixed(2)} TFLOPS | 💾 ${node.gpu_vram_gb} GB\n`;
        });
        ctx.replyWithHTML(response);
      } catch (error) {
        console.error('[Telegram Bot] Errore query nodes:', error.message);
        ctx.reply('⚠️ Errore nel recupero della lista nodi.');
      }
    });

    bot.command('economy', (ctx) => {
      try {
        const stats = db.prepare(`SELECT COALESCE(SUM(credits), 0) as total_credits FROM nodes`).get();
        ctx.replyWithHTML(`<b>💰 SYND Economy</b>\n\nCrediti totali: <b>${parseFloat(stats.total_credits).toFixed(2)} SYND</b>`);
      } catch (error) {
        ctx.reply('⚠️ Errore nel recupero dati economici.');
      }
    });

    bot.launch().then(() => {
      console.log('[Telegram Bot] ✅ Bot avviato e in ascolto con successo!');
    }).catch(err => {
      console.error('[Telegram Bot] ❌ Errore di avvio bot:', err.message);
    });

    process.once('SIGINT', () => { bot.stop('SIGINT'); db.close(); });
    process.once('SIGTERM', () => { bot.stop('SIGTERM'); db.close(); });

  } catch (error) {
    console.error('[Telegram Bot] ❌ ERRORE CRITICO DATABASE:', error.message);
  }
}