import { Telegraf, Markup } from 'telegraf';
import Database from 'better-sqlite3';
import cron from 'node-cron';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHANNEL_USERNAME = '@synd_ai';

if (!BOT_TOKEN) {
  console.warn('[Telegram Bot] TELEGRAM_BOT_TOKEN not found. Bot disabled.');
} else {
  console.log('[Telegram Bot] Token found. Initializing...');
  
  const DB_PATH = process.env.DB_PATH || '/data/db.sqlite';
  console.log(`[Telegram Bot] Database path: ${DB_PATH}`);

  try {
    const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    console.log('[Telegram Bot] SQLite database connected successfully.');

    const bot = new Telegraf(BOT_TOKEN);

    // Main menu keyboard
    const mainMenu = Markup.keyboard([
      ['📊 STATUS', '🖥️ NODES'],
      ['💰 ECONOMY', '🔗 LINKS'],
      ['❤️ SPONSOR']
    ]).resize();

    // Rate limiting (3 seconds)
    const rateLimits = new Map();
    bot.use((ctx, next) => {
      const userId = ctx.from.id;
      const now = Date.now();
      const lastRequest = rateLimits.get(userId) || 0;
      if (now - lastRequest < 3000) return;
      rateLimits.set(userId, now);
      return next();
    });

        // --- FUNCTION TO GENERATE STATUS ---
    function generateStatusMessage() {
      const cutoff = Date.now() - 300000; // 5 minutes

      // Query 1: Live stats (last 5 minutes)
      const stats = db.prepare(`
        SELECT 
          COUNT(*) as node_count, 
          COALESCE(SUM(estimated_tflops), 0) as total_tflops, 
          COALESCE(SUM(gpu_vram_gb), 0) as total_vram,
          COALESCE(SUM(ram_gb), 0) as total_ram,
          COALESCE(SUM(CASE WHEN is_sharing = 1 THEN 1 ELSE 0 END), 0) as sharing_nodes
        FROM nodes WHERE last_heartbeat > ?
      `).get(cutoff);

      // Query 2: Total registered nodes (all time)
      const totalNodes = db.prepare(`SELECT COUNT(*) as total_registered FROM nodes`).get();

      return (
        `<b>🟢 Syndicate AI Daily Network Status</b>\n\n` +
        `🖥️ <b>Live Nodes:</b> ${stats.node_count}\n` +
        `🌐 <b>Total Registered:</b> ${totalNodes.total_registered}\n` +
        `🟢 <b>Sharing Mode:</b> ${stats.sharing_nodes} active\n` +
        `⚡ <b>Total Power:</b> ${parseFloat(stats.total_tflops).toFixed(2)} TFLOPS\n` +
        `💾 <b>Total VRAM:</b> ${parseFloat(stats.total_vram).toFixed(1)} GB\n` +
        `🧠 <b>Total RAM:</b> ${parseFloat(stats.total_ram).toFixed(0)} GB\n\n` +
        `<i>Updated automatically by the coordinator.</i>\n` +
        `🔗 Join us: @synd_ai`
      );
    }

    // --- CRON JOB: Daily status at 11:00 AM Rome time ---
    cron.schedule('0 11 * * *', async () => {
      console.log('[Telegram Bot] 🕒 Running daily status cron job...');
      try {
        const message = generateStatusMessage();
        await bot.telegram.sendMessage(CHANNEL_USERNAME, message, { parse_mode: 'HTML' });
        console.log('[Telegram Bot] ✅ Daily status posted to channel successfully.');
      } catch (error) {
        console.error('[Telegram Bot] ❌ Error posting daily status to channel:', error.message);
      }
    }, { timezone: "Europe/Rome" });

    // /start command
    bot.start((ctx) => {
      ctx.replyWithHTML(
        `<b>🟢 Welcome to the Syndicate AI Network Bot!</b>\n\n` +
        `Monitor the decentralized network in real-time.\n` +
        `Choose an option from the menu below. 👇`,
        mainMenu
      );
    });

    // Button: STATUS
    bot.hears('📊 STATUS', (ctx) => {
      try {
        ctx.replyWithHTML(generateStatusMessage(), mainMenu);
      } catch (error) {
        console.error('[Telegram Bot] Status query error:', error.message);
        ctx.reply('⚠️ Error retrieving data.', mainMenu);
      }
    });

        // Button: NODES (PAGINATED - Telegram limit is 4096 chars)
    bot.hears('🖥️ NODES', (ctx) => {
      try {
        const nodes = db.prepare(`
          SELECT name, tier, cpu_model, ram_gb, gpu_vram_gb, last_heartbeat 
          FROM nodes 
          ORDER BY last_heartbeat DESC
        `).all();

        if (nodes.length === 0) {
          return ctx.reply('No nodes registered in the database yet.', mainMenu);
        }

        // Build a compact summary instead of listing all nodes
        const tierCounts = {};
        let liveCount = 0;
        const now = Date.now();
        
        nodes.forEach(node => {
          const tier = `Tier ${node.tier}`;
          tierCounts[tier] = (tierCounts[tier] || 0) + 1;
          
          const lastSeenMs = node.last_heartbeat > 10000000000 ? node.last_heartbeat : node.last_heartbeat * 1000;
          if (now - lastSeenMs < 7200000) liveCount++;
        });

        const tierSummary = Object.entries(tierCounts)
          .map(([tier, count]) => `${tier}: ${count}`)
          .join('\n');

        // Show top 5 most recent nodes only
        const topNodes = nodes.slice(0, 5);
        let topNodesText = topNodes.map(node => {
          const lastSeenMs = node.last_heartbeat > 10000000000 ? node.last_heartbeat : node.last_heartbeat * 1000;
          const diffMs = now - lastSeenMs;
          const mins = Math.floor(diffMs / 60000);
          const hours = Math.floor(mins / 60);
          const days = Math.floor(hours / 24);
          let timeAgo = mins < 60 ? `${mins}m ago` : (hours < 24 ? `${hours}h ago` : `${days}d ago`);
          const isLive = diffMs < 7200000;
          const statusIcon = isLive ? '🟢' : '⚪';
          return `${statusIcon} <b>${node.name}</b> [${node.tier}] - ${timeAgo}`;
        }).join('\n');

        const message = 
          `<b>🖥️ Network Overview</b>\n\n` +
          `<b>Total Nodes:</b> ${nodes.length}\n` +
          `<b>Live (2h):</b> ${liveCount}\n\n` +
          `<b>Tier Distribution:</b>\n${tierSummary}\n\n` +
          `<b>Most Recent:</b>\n${topNodesText}\n\n` +
          `<i>Full list available in the web dashboard.</i>`;

        ctx.replyWithHTML(message, mainMenu);
      } catch (error) {
        console.error('[Telegram Bot] Nodes error:', error.message);
        ctx.reply('⚠️ Error retrieving node list.', mainMenu);
      }
    });

    // 🆕 Button: SPONSOR (ENGLISH VERSION)
    bot.hears('❤️ SPONSOR', (ctx) => {
      const sponsorKeyboard = Markup.inlineKeyboard([
        [Markup.button.url('☕ Support on Ko-fi', 'https://ko-fi.com/williammartin18336')],
        [Markup.button.url('☕ Buy Me a Coffee', 'https://buymeacoffee.com/syndicateai')],
        [Markup.button.url('🛠️ Support via Thanks.dev', 'https://thanks.dev/u/gh/willmartaqe')]
      ]);

      ctx.replyWithHTML(
        `<b>❤️ Keep Syndicate AI Free & Independent</b>\n\n` +
        `Syndicate AI will always remain <b>free, open-source, and zero-tracking</b>. But independence has a cost.\n\n` +
        `We are building a <b>dedicated Data Center</b> for the network and keeping the P2P infrastructure running 24/7. If you believe the future of coding should be in developers' hands, please consider contributing.\n\n` +
        `Every donation goes directly to software development and community hardware. Thank you for choosing independence! 🛡️`,
        sponsorKeyboard
      );
    });

    // Fallback for text commands
    bot.command('status', (ctx) => ctx.reply('Please use the 📊 STATUS button below!', mainMenu));
    bot.command('nodes', (ctx) => ctx.reply('Please use the 🖥️ NODES button below!', mainMenu));
    bot.command('economy', (ctx) => ctx.reply('Please use the 💰 ECONOMY button below!', mainMenu));
    bot.command('links', (ctx) => ctx.reply('Please use the 🔗 LINKS button below!', mainMenu));
    bot.command('sponsor', (ctx) => ctx.reply('Please use the ❤️ SPONSOR button below!', mainMenu));

    // Launch bot
    bot.launch().then(() => {
      console.log('[Telegram Bot] ✅ Bot launched and listening successfully!');
    }).catch(err => {
      console.error('[Telegram Bot] ❌ Bot launch error:', err.message);
    });

    // Graceful shutdown
    process.once('SIGINT', () => { bot.stop('SIGINT'); db.close(); });
    process.once('SIGTERM', () => { bot.stop('SIGTERM'); db.close(); });

  } catch (error) {
    console.error('[Telegram Bot] ❌ CRITICAL DATABASE ERROR:', error.message);
  }
}