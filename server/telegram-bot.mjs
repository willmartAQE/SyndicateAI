import { Telegraf } from 'telegraf';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Inizializza il bot
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!BOT_TOKEN) {
  console.warn('[Telegram Bot] TELEGRAM_BOT_TOKEN non trovato. Bot disabilitato.');
} else {
  const bot = new Telegraf(BOT_TOKEN);

  // Apri il database in READONLY (sicuro, non blocca il coordinator in scrittura)
  const DB_PATH = process.env.DB_PATH || '/data/db.sqlite'; // Adatta se il tuo DB è altrove
  const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });

  // Rate limiting manuale: 1 richiesta ogni 3 secondi per utente
  const rateLimits = new Map();
  bot.use((ctx, next) => {
    const userId = ctx.from.id;
    const now = Date.now();
    const lastRequest = rateLimits.get(userId) || 0;
    if (now - lastRequest < 3000) return;
    rateLimits.set(userId, now);
    return next();
  });

  // /start e /help
  bot.command(['start', 'help'], (ctx) => {
    ctx.replyWithHTML(
      `<b>🟢 Syndicate AI Network Bot</b>\n\n` +
      `Monitora la rete decentralizzata in tempo reale.\n\n` +
      `/status — Panoramica (Nodi, TFLOPS, VRAM)\n` +
      `/nodes — Top 10 nodi attivi per TFLOPS\n` +
      `/economy — Crediti SYND in circolazione\n` +
      `/settlements — Ultime 5 transazioni P2P`
    );
  });

  // /status
  bot.command('status', (ctx) => {
    try {
      const cutoff = Date.now() - 300000; // 5 minuti fa (last_heartbeat è in epoch ms)
      
      const stats = db.prepare(`
        SELECT 
          COUNT(*) as node_count,
          COALESCE(SUM(estimated_tflops), 0) as total_tflops,
          COALESCE(SUM(gpu_vram_gb), 0) as total_vram,
          COALESCE(SUM(ram_gb), 0) as total_ram,
          COALESCE(SUM(CASE WHEN is_sharing = 1 THEN 1 ELSE 0 END), 0) as sharing_nodes
        FROM nodes
        WHERE last_heartbeat > ?
      `).get(cutoff);

      ctx.replyWithHTML(
        `<b>🟢 Syndicate AI Network Status</b>\n\n` +
        `🖥️ <b>Live Nodes:</b> ${stats.node_count}\n` +
        `🟢 <b>Sharing Mode:</b> ${stats.sharing_nodes} attivi\n` +
        `⚡ <b>Total Power:</b> ${parseFloat(stats.total_tflops).toFixed(2)} TFLOPS\n` +
        `💾 <b>Total VRAM:</b> ${parseFloat(stats.total_vram).toFixed(1)} GB\n` +
        `🧠 <b>Total RAM:</b> ${parseFloat(stats.total_ram).toFixed(0)} GB\n\n` +
        `<i>Aggiornato in tempo reale dal coordinatore.</i>`
      );
    } catch (error) {
      console.error('[Telegram Bot] Errore /status:', error.message);
      ctx.reply('⚠️ Errore nel recupero dei dati. Riprova tra poco.');
    }
  });

  // /nodes
  bot.command('nodes', (ctx) => {
    try {
      const cutoff = Date.now() - 300000;
      
      const nodes = db.prepare(`
        SELECT name, tier, estimated_tflops, gpu_vram_gb, ram_gb, gpu_name, worker_backend
        FROM nodes
        WHERE last_heartbeat > ?
        ORDER BY estimated_tflops DESC
        LIMIT 10
      `).all(cutoff);

      if (nodes.length === 0) {
        return ctx.reply('Nessun nodo attivo al momento. La rete è in standby.');
      }

      let response = `<b>🏆 Top 10 Nodi Attivi</b>\n\n`;
      nodes.forEach((node, index) => {
        const gpuInfo = node.gpu_name ? ` | ${node.gpu_name}` : '';
        response += `${index + 1}. <b>${node.name}</b> [Tier ${node.tier}]\n`;
        response += `   ⚡ ${parseFloat(node.estimated_tflops).toFixed(2)} TFLOPS`;
        response += ` | 💾 ${node.gpu_vram_gb} GB VRAM`;
        response += `${gpuInfo}\n\n`;
      });

      ctx.replyWithHTML(response);
    } catch (error) {
      console.error('[Telegram Bot] Errore /nodes:', error.message);
      ctx.reply('⚠️ Errore nel recupero della lista nodi.');
    }
  });

  // /economy
  bot.command('economy', (ctx) => {
    try {
      const stats = db.prepare(`
        SELECT 
          COALESCE(SUM(credits), 0) as total_credits,
          COUNT(*) as total_nodes
        FROM nodes
      `).get();

      const settlements = db.prepare(`
        SELECT COALESCE(SUM(credits_transferred), 0) as total_transferred,
               COUNT(*) as total_tx
        FROM task_settlements
      `).get();

      ctx.replyWithHTML(
        `<b>💰 SYND Economy</b>\n\n` +
        `Crediti totali distribuiti: <b>${parseFloat(stats.total_credits).toFixed(2)} SYND</b>\n` +
        `Nodi registrati: <b>${stats.total_nodes}</b>\n\n` +
        `<b>Transazioni P2P totali:</b> ${settlements.total_tx}\n` +
        `Crediti trasferiti: <b>${parseFloat(settlements.total_transferred).toFixed(2)} SYND</b>\n\n` +
        `<i>I crediti vengono generati solo quando i nodi condividono compute reale.</i>`
      );
    } catch (error) {
      console.error('[Telegram Bot] Errore /economy:', error.message);
      ctx.reply('⚠️ Errore nel recupero dei dati economici.');
    }
  });

  // /settlements (ultime 5 transazioni P2P)
  bot.command('settlements', (ctx) => {
    try {
      const settlements = db.prepare(`
        SELECT worker_name, worker_tier, model, credits_transferred, duration_sec, created_at
        FROM task_settlements
        ORDER BY created_at DESC
        LIMIT 5
      `).all();

      if (settlements.length === 0) {
        return ctx.reply('Nessuna transazione P2P registrata finora.');
      }

      let response = `<b>🔄 Ultime 5 Transazioni P2P</b>\n\n`;
      settlements.forEach((s, i) => {
        const timeAgo = Math.floor((Date.now() - s.created_at) / 60000);
        response += `${i + 1}. <b>${s.worker_name}</b> [Tier ${s.worker_tier}]\n`;
        response += `   Modello: ${s.model}\n`;
        response += `   ⏱ ${parseFloat(s.duration_sec).toFixed(1)}s → <b>+${parseFloat(s.credits_transferred).toFixed(3)} SYND</b>\n`;
        response += `   <i>${timeAgo} min fa</i>\n\n`;
      });

      ctx.replyWithHTML(response);
    } catch (error) {
      console.error('[Telegram Bot] Errore /settlements:', error.message);
      ctx.reply('⚠️ Errore nel recupero delle transazioni.');
    }
  });

  // Avvia il bot
  bot.launch().then(() => {
    console.log('[Telegram Bot] Bot avviato e in ascolto...');
  }).catch(err => {
    console.error('[Telegram Bot] Errore di avvio:', err.message);
  });

  // Chiusura pulita
  process.once('SIGINT', () => { bot.stop('SIGINT'); db.close(); });
  process.once('SIGTERM', () => { bot.stop('SIGTERM'); db.close(); });
}