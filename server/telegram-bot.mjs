import { Telegraf, Markup } from 'telegraf';
import Database from 'better-sqlite3';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!BOT_TOKEN) {
  console.warn('[Telegram Bot] TELEGRAM_BOT_TOKEN non trovato. Bot disabilitato.');
} else {
  console.log('[Telegram Bot] Token trovato. Inizializzazione in corso...');
  
  const DB_PATH = process.env.DB_PATH || '/data/db.sqlite';
  console.log(`[Telegram Bot] Percorso database: ${DB_PATH}`);

  try {
    const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    console.log('[Telegram Bot] Database SQLite connesso con successo.');

    const bot = new Telegraf(BOT_TOKEN);

    // Definizione della tastiera principale (bottoni)
    const mainMenu = Markup.keyboard([
      ['📊 STATUS', '🖥️ NODES'],
      ['💰 ECONOMY', '🔗 LINKS']
    ]).resize();

    // Rate limiting semplice (3 secondi)
    const rateLimits = new Map();
    bot.use((ctx, next) => {
      const userId = ctx.from.id;
      const now = Date.now();
      const lastRequest = rateLimits.get(userId) || 0;
      if (now - lastRequest < 3000) return;
      rateLimits.set(userId, now);
      return next();
    });

    // Comando /start
    bot.start((ctx) => {
      ctx.replyWithHTML(
        `<b>🟢 Benvenuto nel Syndicate AI Network Bot!</b>\n\n` +
        `Monitora la rete decentralizzata in tempo reale.\n` +
        `Scegli un'opzione dal menu in basso. 👇`,
        mainMenu
      );
    });

    // Bottoni: STATUS
    bot.hears('📊 STATUS', (ctx) => {
      try {
        const cutoff = Date.now() - 300000; // 5 minuti
        const stats = db.prepare(`
          SELECT 
            COUNT(*) as node_count, 
            COALESCE(SUM(estimated_tflops), 0) as total_tflops, 
            COALESCE(SUM(gpu_vram_gb), 0) as total_vram,
            COALESCE(SUM(ram_gb), 0) as total_ram,
            COALESCE(SUM(CASE WHEN is_sharing = 1 THEN 1 ELSE 0 END), 0) as sharing_nodes
          FROM nodes WHERE last_heartbeat > ?
        `).get(cutoff);

        ctx.replyWithHTML(
          `<b>🟢 Syndicate AI Network Status</b>\n\n` +
          `🖥️ <b>Live Nodes:</b> ${stats.node_count}\n` +
          `🟢 <b>Sharing Mode:</b> ${stats.sharing_nodes} attivi\n` +
          `⚡ <b>Total Power:</b> ${parseFloat(stats.total_tflops).toFixed(2)} TFLOPS\n` +
          `💾 <b>Total VRAM:</b> ${parseFloat(stats.total_vram).toFixed(1)} GB\n` +
          `🧠 <b>Total RAM:</b> ${parseFloat(stats.total_ram).toFixed(0)} GB\n\n` +
          `<i>Aggiornato in tempo reale dal coordinatore.</i>`,
          mainMenu
        );
      } catch (error) {
        console.error('[Telegram Bot] Errore query status:', error.message);
        ctx.reply('⚠️ Errore nel recupero dei dati.', mainMenu);
      }
    });

    // Bottoni: NODES
    bot.hears('🖥️ NODES', (ctx) => {
      try {
        const cutoff = Date.now() - 300000;
        const nodes = db.prepare(`
          SELECT name, tier, cpu_model, ram_gb, gpu_vram_gb 
          FROM nodes WHERE last_heartbeat > ? 
          ORDER BY estimated_tflops DESC LIMIT 10
        `).all(cutoff);

        if (nodes.length === 0) {
          return ctx.reply('Nessun nodo attivo al momento. La rete è in standby.', mainMenu);
        }

        let response = `<b>🏆 Top Nodi Attivi</b>\n\n`;
        nodes.forEach((node, i) => {
          const cpu = node.cpu_model ? node.cpu_model.split(' ').slice(0, 4).join(' ') : 'Unknown CPU'; // Tronca nomi CPU troppo lunghi
          response += `<b>${i + 1}. ${node.name}</b> [Tier ${node.tier}]\n`;
          response += `   🧠 ${node.ram_gb} GB RAM | 💾 ${node.gpu_vram_gb} GB VRAM\n`;
          response += `   ⚙️ ${cpu}\n\n`;
        });

        ctx.replyWithHTML(response, mainMenu);
      } catch (error) {
        console.error('[Telegram Bot] Errore query nodes:', error.message);
        ctx.reply('⚠️ Errore nel recupero della lista nodi.', mainMenu);
      }
    });

    // Bottoni: ECONOMY
    bot.hears('💰 ECONOMY', (ctx) => {
      try {
        const stats = db.prepare(`SELECT COALESCE(SUM(credits), 0) as total_credits, COUNT(*) as total_nodes FROM nodes`).get();
        const settlements = db.prepare(`SELECT COALESCE(SUM(credits_transferred), 0) as total_tx FROM task_settlements`).get();
        
        ctx.replyWithHTML(
          `<b>💰 SYND Economy</b>\n\n` +
          `Crediti totali distribuiti: <b>${parseFloat(stats.total_credits).toFixed(2)} SYND</b>\n` +
          `Nodi registrati: <b>${stats.total_nodes}</b>\n\n` +
          `Transazioni P2P totali: <b>${parseFloat(settlements.total_tx).toFixed(0)}</b>\n\n` +
          `<i>I crediti vengono generati solo condividendo compute reale.</i>`,
          mainMenu
        );
      } catch (error) {
        ctx.reply('⚠️ Errore nel recupero dati economici.', mainMenu);
      }
    });

    // Bottoni: LINKS
    bot.hears('🔗 LINKS', (ctx) => {
      ctx.replyWithHTML(
        `<b>🔗 Link Utili Syndicate AI</b>\n\n` +
        `💻 <b>GitHub Repo:</b>\nhttps://github.com/willmartAQE/SyndicateAI\n\n` +
        `🌐 <b>Coordinatore Live:</b>\nhttps://synd-ai-wm-01.fly.dev\n\n` +
        `<i>Unisciti alla rete e diventa un nodo Tier S!</i>`,
        mainMenu
      );
    });

    // Fallback per comandi testuali (es. se scrivono /status invece di premere il bottone)
    bot.command('status', (ctx) => ctx.reply('Usa il bottone 📊 STATUS qui sotto!', mainMenu));
    bot.command('nodes', (ctx) => ctx.reply('Usa il bottone 🖥️ NODES qui sotto!', mainMenu));

    // Avvio
    bot.launch().then(() => {
      console.log('[Telegram Bot] ✅ Bot avviato e in ascolto con successo!');
    }).catch(err => {
      console.error('[Telegram Bot] ❌ Errore di avvio bot:', err.message);
    });

    // Chiusura pulita
    process.once('SIGINT', () => { bot.stop('SIGINT'); db.close(); });
    process.once('SIGTERM', () => { bot.stop('SIGTERM'); db.close(); });

  } catch (error) {
    console.error('[Telegram Bot] ❌ ERRORE CRITICO DATABASE:', error.message);
  }
}