import { Language, NodeTier } from '../types';

export interface TranslationDict {
  splash: {
    taglineLine1: string;
    taglineLine2: string;
    initializing: string;
  };
  header: {
    subtitle: string;
    ollamaActive: string;
    ollamaOffline: string;
    settings: string;
    bannerNotDetectedPrefix: string;
    bannerNotDetectedMiddle: string;
    bannerNotDetectedSuffix: string;
    downloadOllama: string;
    retry: string;
  };
  chat: {
    title: string;
    subtitle: string;
    clearTooltip: string;
    modelLabel: string;
    localBadge: string;
    welcomeMessage: string;
    quickPromptsTitle: string;
    quickPrompts: string[];
    singleBlockSent: string;
    multiBlocksSent: (count: number) => string;
    modelTag: string;
    generatingWith: string;
    inProgress: string;
    placeholderReady: string;
    placeholderOffline: string;
    shiftEnterHint: string;
    generate: string;
    generating: string;
    stop: string;
    deepLoopLabel: string;
    deepLoopOff: string;
    deepLoopEco: string;
    deepLoopMax: string;
    deepLoopTooltip: string;
    phaseDraft: string;
    phaseAudit: string;
    phaseRefine: string;
    passLabel: (pass: number, max: number) => string;
    earlyExitBadge: string;
    refinedBadge: string;
    directBadge: string;
    zeroCreditsLocal: string;
    unexpectedError: string;
    syndFallbackNote: string;
  };
  codeViewer: {
    emptyTitle: string;
    streamingBadge: string;
    linesActive: (count: number) => string;
    emptySubtitle: string;
    snippetLabel: (idx: number, lang: string) => string;
    preview: string;
    edit: string;
    copied: string;
    copy: string;
    save: string;
    saved: string;
    saveError: string;
    readyTitle: string;
    readyDescription: string;
    readyPill: string;
  };
  network: {
    title: string;
    coordinatorOnline: string;
    coordinatorOffline: string;
    refreshTooltip: string;
    creditsTitle: string;
    sharingActive: string;
    paused: string;
    ratePrefix: string;
    rateUnit: string;
    syncing: string;
    deactivateSharing: string;
    activateSharing: string;
    lastHeartbeat: string;
    nodeProfile: string;
    detecting: string;
    integratedNa: string;
    noDedicatedGpu: string;
    onlineNodes: string;
    sharingNodes: string;
    livePowerTitle: string;
    livePowerSubtitle: string;
    livePowerEstLabel: string;
    cpuBenchmarkLabel: string;
    nodeComputeLabel: string;
    cpuCoresLabel: string;
    ramTotalLabel: string;
    vramTotalLabel: string;
    activelySharingLabel: string;
    privacyTitle: string;
    privacyBody: string;
    leaderboardTitle: string;
    topCount: (count: number) => string;
    noNodes: string;
    startServerHint: string;
    youSuffix: string;
    statusSharing: string;
    statusOnline: string;
    statusOffline: string;
    tierDescriptions: Record<NodeTier, string>;
  };
  settings: {
    title: string;
    subtitle: string;
    tabGeneral: string;
    tabProfile: string;
    sharingTitle: string;
    sharingDesc: string;
    privacyNoticeTitle: string;
    privacyNoticeBody: string;
    languageLabel: string;
    languageIt: string;
    languageEn: string;
    nodeNameLabel: string;
    nodeNamePlaceholder: string;
    serverUrlLabel: string;
    ollamaUrlLabel: string;
    defaultModelLabel: string;
    tieringRulesTitle: string;
    tierS: string;
    tierA: string;
    tierB: string;
    tierC: string;
    cancel: string;
    save: string;
    saving: string;
  };
}

export const TRANSLATIONS: Record<Language, TranslationDict> = {
  it: {
    splash: {
      taglineLine1: 'SYND: The Alliance They Can’t Control.',
      taglineLine2: 'One Machine is a Tool. The Syndicate is a Weapon.',
      initializing: 'Inizializzazione nodo locale anonimo...',
    },
    header: {
      subtitle: 'Vibe Coding Decentralizzato',
      ollamaActive: 'Attivo',
      ollamaOffline: 'Ollama Offline',
      settings: 'Impostazioni',
      bannerNotDetectedPrefix: 'Ollama non rilevato su',
      bannerNotDetectedMiddle: 'Installalo e avvialo, poi esegui',
      bannerNotDetectedSuffix: 'per generare codice in locale.',
      downloadOllama: 'Scarica Ollama',
      retry: 'Riprova',
    },
    chat: {
      title: 'Vibe Coding Chat',
      subtitle: 'Generazione AI 100% locale',
      clearTooltip: 'Pulisci conversazione',
      modelLabel: 'Modello:',
      localBadge: 'Locale',
      welcomeMessage:
        'Ciao! Sono **Synd AI**, il tuo assistente locale per il Vibe Coding decentralizzato.\n\nScrivi un prompt qui sotto (es. *"Crea una funzione JS per calcolare la fattoriale"*) per generare codice tramite Ollama, oppure attiva la **Sharing Mode** per condividere esclusivamente la tua potenza di calcolo anonima e guadagnare **Crediti SYND**.',
      quickPromptsTitle: 'Prompt rapidi:',
      quickPrompts: [
        'Crea una funzione JS per calcolare la fattoriale',
        'Scrivi un hook React per il debounce di una ricerca',
        'Crea un endpoint Express con validazione JSON in TypeScript',
        'Scrivi una funzione Rust che legge un file CSV e somma una colonna',
      ],
      singleBlockSent: '1 blocco di codice inviato al Code Viewer',
      multiBlocksSent: (count) => `${count} blocchi di codice inviati al Code Viewer`,
      modelTag: 'Modello:',
      generatingWith: 'Elaborazione con',
      inProgress: 'in corso...',
      placeholderReady: 'Descrivi cosa vuoi programmare... (Invio per inviare)',
      placeholderOffline: 'Avvia Ollama per generare codice in locale...',
      shiftEnterHint: 'Shift+Invio per andare a capo',
      generate: 'Genera',
      generating: 'Genero...',
      stop: 'Stop',
      deepLoopLabel: 'Deep Loop:',
      deepLoopOff: 'Off',
      deepLoopEco: '2× Eco',
      deepLoopMax: '3× Max',
      deepLoopTooltip:
        'Bozza → Micro-Audit silenzioso (max 220 token) → Rifinitura solo se necessario (Early-Exit PASS_OK = 0 sprechi)',
      phaseDraft: 'Bozza veloce...',
      phaseAudit: 'Micro-Audit codice...',
      phaseRefine: 'Rifinitura chirurgica...',
      passLabel: (pass, max) => `Pass ${pass}/${max}`,
      earlyExitBadge: 'Early Exit ✓',
      refinedBadge: 'Rifinito',
      directBadge: 'Diretto',
      zeroCreditsLocal: '0 SYND • Locale',
      unexpectedError: 'Errore imprevisto durante la generazione con Ollama.',
      syndFallbackNote:
        "Nota SYND: nella versione completa del protocollo, se il modello non è disponibile in locale, la richiesta viene instradata verso i nodi Tier S/A della rete SYND.",
    },
    codeViewer: {
      emptyTitle: 'Code Workspace',
      streamingBadge: 'Streaming',
      linesActive: (count) => `${count} righe • Syntax Highlighting attivo`,
      emptySubtitle: 'Il codice generato apparirà qui in tempo reale',
      snippetLabel: (idx, lang) => `Snippet #${idx + 1} (${lang})`,
      preview: 'Anteprima',
      edit: 'Modifica',
      copied: 'Copiato!',
      copy: 'Copia',
      save: 'Salva',
      saved: 'Salvato!',
      saveError: 'Impossibile salvare il file.',
      readyTitle: 'Pronto per il Vibe Coding',
      readyDescription:
        'Invia una richiesta nella chat a sinistra. Il codice generato dal tuo modello Ollama locale verrà estratto automaticamente qui con evidenziazione della sintassi.',
      readyPill: 'Esecuzione 100% locale e privata • Zero dati personali inviati',
    },
    network: {
      title: 'Rete SYND & Crediti',
      coordinatorOnline: 'Coordinatore connesso',
      coordinatorOffline: 'Coordinatore offline',
      refreshTooltip: 'Aggiorna classifica e potenza live',
      creditsTitle: 'Crediti SYND',
      sharingActive: 'Sharing Attivo',
      paused: 'In Pausa',
      ratePrefix: 'Tariffa Time-for-Compute:',
      rateUnit: '+0.01 SYND / min',
      syncing: 'Sincronizzazione...',
      deactivateSharing: 'Disattiva Sharing Mode',
      activateSharing: 'Attiva Sharing Mode',
      lastHeartbeat: 'Ultimo heartbeat:',
      nodeProfile: 'Profilo Nodo Anonimo',
      detecting: 'Rilevamento...',
      integratedNa: 'Integrata / N.D.',
      noDedicatedGpu: 'Nessuna GPU dedicata',
      onlineNodes: 'Nodi Online',
      sharingNodes: 'In Sharing',
      livePowerTitle: 'Potenza Live SYND',
      livePowerSubtitle: 'Benchmark CPU reale + calibrazione per classe GPU',
      livePowerEstLabel: 'Potenza Calibrata',
      cpuBenchmarkLabel: 'Benchmark CPU',
      nodeComputeLabel: 'Potenza Nodo',
      cpuCoresLabel: 'Core CPU',
      ramTotalLabel: 'RAM Live',
      vramTotalLabel: 'GPU VRAM',
      activelySharingLabel: 'In sharing attivo:',
      privacyTitle: 'Zero Dati Personali',
      privacyBody:
        'SYND AI non legge né registra dati personali, IP, hostname, prompt o codice. Condivide solo capacità di calcolo anonima.',
      leaderboardTitle: 'Leaderboard Nodi Live',
      topCount: (count) => `${count} live`,
      noNodes: 'Nessun nodo attivo live al momento.',
      startServerHint: 'Avvia il server per vedere la classifica live.',
      youSuffix: '(Tu)',
      statusSharing: 'Sharing attivo',
      statusOnline: 'Online',
      statusOffline: 'Offline',
      tierDescriptions: {
        S: 'RAM >= 64 GB o GPU VRAM >= 24 GB',
        A: 'RAM >= 32 GB o GPU VRAM >= 12 GB',
        B: 'RAM >= 16 GB',
        C: 'Configurazione base',
      },
    },
    settings: {
      title: 'Impostazioni Nodo & AI',
      subtitle: 'Configura lingua, condivisione risorse, server SYND e Ollama',
      tabGeneral: 'Generale',
      tabProfile: 'Profilo',
      sharingTitle: 'Condivisione Risorse (Sharing Mode)',
      sharingDesc: 'Invia heartbeat ogni 5s e accumula 0.01 Crediti SYND/min',
      privacyNoticeTitle: 'Garanzia Privacy-by-Design',
      privacyNoticeBody:
        'Usa un alias anonimo: SYND AI non raccoglie email, IP, nome dispositivo, prompt o codice.',
      languageLabel: 'Lingua Interfaccia',
      languageIt: 'Italiano',
      languageEn: 'English',
      nodeNameLabel: 'Alias Anonimo Nodo',
      nodeNamePlaceholder: 'Es. SYND-Alpha-01',
      serverUrlLabel: 'URL Server di Coordinamento SYND',
      ollamaUrlLabel: 'Endpoint Ollama Locale',
      defaultModelLabel: 'Modello Predefinito',
      tieringRulesTitle: 'Regole Tiering MVP:',
      tierS: 'Tier S: RAM >= 64GB o VRAM >= 24GB',
      tierA: 'Tier A: RAM >= 32GB o VRAM >= 12GB',
      tierB: 'Tier B: RAM >= 16GB',
      tierC: 'Tier C: Tutto il resto',
      cancel: 'Annulla',
      save: 'Salva Impostazioni',
      saving: 'Salvataggio...',
    },
  },
  en: {
    splash: {
      taglineLine1: 'SYND: The Alliance They Can’t Control.',
      taglineLine2: 'One Machine is a Tool. The Syndicate is a Weapon.',
      initializing: 'Initializing anonymous local node...',
    },
    header: {
      subtitle: 'Decentralized Vibe Coding',
      ollamaActive: 'Online',
      ollamaOffline: 'Ollama Offline',
      settings: 'Settings',
      bannerNotDetectedPrefix: 'Ollama not detected at',
      bannerNotDetectedMiddle: 'Install and start it, then run',
      bannerNotDetectedSuffix: 'to generate code locally.',
      downloadOllama: 'Download Ollama',
      retry: 'Retry',
    },
    chat: {
      title: 'Vibe Coding Chat',
      subtitle: '100% local AI generation',
      clearTooltip: 'Clear conversation',
      modelLabel: 'Model:',
      localBadge: 'Local',
      welcomeMessage:
        'Hi! I am **Synd AI**, your local assistant for decentralized Vibe Coding.\n\nWrite a prompt below (e.g. *"Create a JS function to compute a factorial"*) to generate code via Ollama, or enable **Sharing Mode** to share strictly anonymous compute power and earn **SYND Credits**.',
      quickPromptsTitle: 'Quick prompts:',
      quickPrompts: [
        'Create a JS function to compute a factorial',
        'Write a React hook for debouncing a search input',
        'Create an Express endpoint with JSON validation in TypeScript',
        'Write a Rust function that reads a CSV file and sums a column',
      ],
      singleBlockSent: '1 code block sent to Code Viewer',
      multiBlocksSent: (count) => `${count} code blocks sent to Code Viewer`,
      modelTag: 'Model:',
      generatingWith: 'Generating with',
      inProgress: '...',
      placeholderReady: 'Describe what you want to build... (Enter to send)',
      placeholderOffline: 'Start Ollama to generate code locally...',
      shiftEnterHint: 'Shift+Enter for new line',
      generate: 'Generate',
      generating: 'Generating...',
      stop: 'Stop',
      deepLoopLabel: 'Deep Loop:',
      deepLoopOff: 'Off',
      deepLoopEco: '2× Eco',
      deepLoopMax: '3× Max',
      deepLoopTooltip:
        'Draft → Silent Micro-Audit (max 220 tokens) → Refine only if defects are found (Early-Exit PASS_OK = zero waste)',
      phaseDraft: 'Fast draft...',
      phaseAudit: 'Micro-Audit...',
      phaseRefine: 'Surgical refine...',
      passLabel: (pass, max) => `Pass ${pass}/${max}`,
      earlyExitBadge: 'Early Exit ✓',
      refinedBadge: 'Refined',
      directBadge: 'Direct',
      zeroCreditsLocal: '0 SYND • Local',
      unexpectedError: 'Unexpected error while generating with Ollama.',
      syndFallbackNote:
        'SYND Note: in the full protocol release, if a model is missing locally, the task will be routed to Tier S/A nodes on the SYND network.',
    },
    codeViewer: {
      emptyTitle: 'Code Workspace',
      streamingBadge: 'Streaming',
      linesActive: (count) => `${count} lines • Syntax Highlighting active`,
      emptySubtitle: 'Generated code will appear here in real time',
      snippetLabel: (idx, lang) => `Snippet #${idx + 1} (${lang})`,
      preview: 'Preview',
      edit: 'Edit',
      copied: 'Copied!',
      copy: 'Copy',
      save: 'Save',
      saved: 'Saved!',
      saveError: 'Failed to save file.',
      readyTitle: 'Ready for Vibe Coding',
      readyDescription:
        'Send a prompt in the chat on the left. Code generated by your local Ollama model will be extracted here automatically with syntax highlighting.',
      readyPill: '100% local & private execution • Zero personal data sent',
    },
    network: {
      title: 'SYND Network & Credits',
      coordinatorOnline: 'Coordinator connected',
      coordinatorOffline: 'Coordinator offline',
      refreshTooltip: 'Refresh leaderboard and live compute power',
      creditsTitle: 'SYND Credits',
      sharingActive: 'Sharing Active',
      paused: 'Paused',
      ratePrefix: 'Time-for-Compute rate:',
      rateUnit: '+0.01 SYND / min',
      syncing: 'Syncing...',
      deactivateSharing: 'Stop Sharing Mode',
      activateSharing: 'Start Sharing Mode',
      lastHeartbeat: 'Last heartbeat:',
      nodeProfile: 'Anonymous Node Profile',
      detecting: 'Detecting...',
      integratedNa: 'Integrated / N/A',
      noDedicatedGpu: 'No dedicated GPU',
      onlineNodes: 'Online Nodes',
      sharingNodes: 'Sharing Now',
      livePowerTitle: 'SYND Live Compute Power',
      livePowerSubtitle: 'Real CPU benchmark + GPU-class calibration',
      livePowerEstLabel: 'Calibrated Power',
      cpuBenchmarkLabel: 'CPU Benchmark',
      nodeComputeLabel: 'Node Power',
      cpuCoresLabel: 'CPU Cores',
      ramTotalLabel: 'Live RAM',
      vramTotalLabel: 'GPU VRAM',
      activelySharingLabel: 'Actively sharing:',
      privacyTitle: 'Zero Personal Data',
      privacyBody:
        'SYND AI never collects or stores personal data, IPs, hostnames, prompts, or code. Only anonymous compute capacity is shared.',
      leaderboardTitle: 'Live Nodes Leaderboard',
      topCount: (count) => `${count} live`,
      noNodes: 'No live nodes active right now.',
      startServerHint: 'Start the coordination server to view the live leaderboard.',
      youSuffix: '(You)',
      statusSharing: 'Sharing active',
      statusOnline: 'Online',
      statusOffline: 'Offline',
      tierDescriptions: {
        S: 'RAM >= 64 GB or GPU VRAM >= 24 GB',
        A: 'RAM >= 32 GB or GPU VRAM >= 12 GB',
        B: 'RAM >= 16 GB',
        C: 'Base configuration',
      },
    },
    settings: {
      title: 'Node & AI Settings',
      subtitle: 'Configure language, resource sharing, SYND server, and Ollama',
      tabGeneral: 'General',
      tabProfile: 'Profile',
      sharingTitle: 'Resource Sharing (Sharing Mode)',
      sharingDesc: 'Sends a heartbeat every 5s to earn 0.01 SYND Credits/min',
      privacyNoticeTitle: 'Privacy-by-Design Guarantee',
      privacyNoticeBody:
        'Use an anonymous alias: SYND AI never collects emails, IPs, device names, prompts, or code.',
      languageLabel: 'Interface Language',
      languageIt: 'Italiano',
      languageEn: 'English',
      nodeNameLabel: 'Anonymous Node Alias',
      nodeNamePlaceholder: 'e.g. SYND-Alpha-01',
      serverUrlLabel: 'SYND Coordination Server URL',
      ollamaUrlLabel: 'Local Ollama Endpoint',
      defaultModelLabel: 'Default Model',
      tieringRulesTitle: 'MVP Tiering Rules:',
      tierS: 'Tier S: RAM >= 64GB or VRAM >= 24GB',
      tierA: 'Tier A: RAM >= 32GB or VRAM >= 12GB',
      tierB: 'Tier B: RAM >= 16GB',
      tierC: 'Tier C: Everything else',
      cancel: 'Cancel',
      save: 'Save Settings',
      saving: 'Saving...',
    },
  },
};
