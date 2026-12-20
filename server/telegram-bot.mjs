import { Telegraf, Markup } from 'telegraf';
import Database from 'better-sqlite3';
import cron from 'node-cron';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHANNEL_USERNAME = '@synd_ai';

// Helper to avoid special chars in DB breaking Telegram HTML parsing
const escapeHtml = (text) => {
  if (!text) return 'Unknown';
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};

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
      if (now - lastRequest < 3000) {
        console.log(`[RATE LIMIT] Blocked request from user ${userId}`);
        return;
      }
      rateLimits.set(userId, now);
      return next();
    });

    // --- FUNCTION TO GENERATE STATUS ---
    function generateStatusMessage() {
      const cutoff = Date.now() - 300000; // 5 minutes

      const stats = db.prepare(`
        SELECT 
          COUNT(*) as node_count, 
          COALESCE(SUM(estimated_tflops), 0) as total_tflops, 
          COALESCE(SUM(gpu_vram_gb), 0) as total_vram,
          COALESCE(SUM(ram_gb), 0) as total_ram,
          COALESCE(SUM(CASE WHEN is_sharing = 1 THEN 1 ELSE 0 END), 0) as sharing_nodes
        FROM nodes WHERE last_heartbeat > ?
      `).get(cutoff);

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

    // Button: NODES (Detailed, filtered to last 5 days, English, with safety truncation)
    bot.hears('🖥️ NODES', async (ctx) => {
      try {
        const nowMs = Date.now();
        const fiveDaysAgoMs = nowMs - (5 * 24 * 60 * 60 * 1000);
        
        const allNodes = db.prepare(`
          SELECT name, tier, ram_gb, gpu_vram_gb, last_heartbeat 
          FROM nodes 
          ORDER BY last_heartbeat DESC
        `).all();

        const recentNodes = allNodes.filter(node => {
          const lastSeenMs = node.last_heartbeat > 10000000000 ? node.last_heartbeat : node.last_heartbeat * 1000;
          return lastSeenMs >= fiveDaysAgoMs;
        });

        if (recentNodes.length === 0) {
          return ctx.reply('No active nodes in the last 5 days.', mainMenu);
        }

        let nodesText = recentNodes.map(node => {
          const lastSeenMs = node.last_heartbeat > 10000000000 ? node.last_heartbeat : node.last_heartbeat * 1000;
          const diffMs = nowMs - lastSeenMs;
          const mins = Math.floor(diffMs / 60000);
          const hours = Math.floor(mins / 60);
          const days = Math.floor(hours / 24);
          
          const timeAgo = mins < 60 ? `${mins}m ago` : (hours < 24 ? `${hours}h ago` : `${days}d ago`);
          const isLive = diffMs < 7200000;
          const statusIcon = isLive ? '🟢' : '🟡';
          
          return `${statusIcon} <b>${escapeHtml(node.name)}</b> [Tier ${escapeHtml(node.tier)}]\n` +
                 `   🧠 ${node.ram_gb} GB RAM | 💾 ${node.gpu_vram_gb} GB VRAM\n` +
                 `   🕒 Last ping: <i>${timeAgo}</i>`;
        }).join('\n\n');

        if (nodesText.length > 3800) {
          nodesText = nodesText.substring(0, 3700) + '\n\n<i>...and others. List truncated due to Telegram limits.</i>';
        }

        const message = 
          `<b>🖥️ Active Nodes (Last 5 Days)</b>\n` +
          `<b>Total shown:</b> ${recentNodes.length}\n\n` +
          `${nodesText}`;

        await ctx.replyWithHTML(message, mainMenu);
      } catch (error) {
        console.error('[NODES ERROR]', error);
        ctx.reply('⚠️ Error retrieving node list. Check server logs.', mainMenu);
      }
    });

    // Button: LINKS (Updated with correct GitHub Pages URL)
    bot.hears('🔗 LINKS', async (ctx) => {
      try {
        const message = 
          `<b>🔗 Useful Links</b>\n\n` +
          `🌐 <b>Website:</b> <a href="https://willmartaqe.github.io/SyndicateAI/">willmartaqe.github.io/SyndicateAI/</a>\n` +
          `💻 <b>GitHub:</b> <a href="https://github.com/willmartAQE/SyndicateAI">github.com/willmartAQE/SyndicateAI</a>\n` +
          `📢 <b>Telegram Channel:</b> @synd_ai\n` +
          `🤖 <b>Network Bot:</b> @SyndNetBot`;
        await ctx.replyWithHTML(message, mainMenu);
      } catch (error) {
        console.error('[LINKS ERROR]', error);
        ctx.reply('⚠️ Error showing links.', mainMenu);
      }
    });

            // Button: ECONOMY (English + SYND stats from nodes.credits + task_settlements)
    bot.hears('💰 ECONOMY', async (ctx) => {
      try {
        const totalNodes = db.prepare(`SELECT COUNT(*) as count FROM nodes`).get();
        const sharingNodes = db.prepare(`SELECT COUNT(*) as count FROM nodes WHERE is_sharing = 1`).get();
        
        let totalGenerated = 0;
        let totalSpent = 0;
        let totalTasks = 0;
        let totalTokens = 0;
        
        try {
          // SYND Generati = somma dei crediti di tutti i nodi (include Time-for-Compute + task settlements)
          const nodesCredits = db.prepare(`
            SELECT COALESCE(SUM(credits), 0) as total_credits
            FROM nodes
          `).get();
          totalGenerated = nodesCredits.total_credits;
          
          // SYND Spesi = somma dei credits_transferred dalla tabella task_settlements
          const taskStats = db.prepare(`
            SELECT 
              COALESCE(SUM(credits_transferred), 0) as total_spent,
              COUNT(*) as total_tasks,
              COALESCE(SUM(tokens_generated), 0) as total_tokens
            FROM task_settlements
          `).get();
          
          totalSpent = taskStats.total_spent;
          totalTasks = taskStats.total_tasks;
          totalTokens = taskStats.total_tokens;
        } catch (e) {
          console.log('[Telegram Bot] Error querying economy stats:', e.message);
        }

        const message = 
          `<b>💰 Syndicate AI Economy</b>\n\n` +
          `<b>Total Registered Nodes:</b> ${totalNodes.count}\n` +
          `<b>Nodes in Sharing Mode:</b> ${sharingNodes.count}\n\n` +
          `<b>💎 Total SYND Generated:</b> ${Number(totalGenerated).toFixed(2)}\n` +
          `<b>💸 Total SYND Spent:</b> ${Number(totalSpent).toFixed(2)}\n\n` +
          `<b>📊 Tasks Completed:</b> ${totalTasks}\n` +
          `<b>🔤 Tokens Generated:</b> ${Number(totalTokens).toLocaleString()}\n\n` +
          `<i>Earn SYND credits by sharing your idle GPU/CPU with the swarm.</i>\n` +
          `<i>Full transaction ledger arriving in v0.2.0.</i>`;
          
        await ctx.replyWithHTML(message, mainMenu);
      } catch (error) {
        console.error('[ECONOMY ERROR]', error);
        ctx.reply('⚠️ Error retrieving economy statistics. Check logs.', mainMenu);
      }
    });

    // Button: SPONSOR
    bot.hears('❤️ SPONSOR', async (ctx) => {
      const sponsorKeyboard = Markup.inlineKeyboard([
        [Markup.button.url('☕ Support on Ko-fi', 'https://ko-fi.com/williammartin18336')],
        [Markup.button.url('☕ Buy Me a Coffee', 'https://buymeacoffee.com/syndicateai')],
        [Markup.button.url('🛠️ Support via Thanks.dev', 'https://thanks.dev/u/gh/willmartaqe')]
      ]);

      await ctx.replyWithHTML(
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