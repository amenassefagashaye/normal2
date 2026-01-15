// WebSocket Server for Multiplayer Bingo Game
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { v4 } from "https://deno.land/std@0.168.0/uuid/mod.ts";

// Game types and interfaces
interface Player {
  id: string;
  ws: WebSocket;
  name: string;
  phone: string;
  stake: number;
  boardId: number;
  boardNumbers: number[];
  status: 'waiting' | 'ready' | 'playing' | 'won' | 'lost';
  markedNumbers: Set<number>;
  balance: number;
  isAdmin: boolean;
  lastActivity: number;
}

interface Game {
  id: string;
  type: string;
  status: 'waiting' | 'running' | 'finished';
  stake: number;
  maxPlayers: number;
  currentNumber: number | null;
  currentLetter: string | null;
  calledNumbers: number[];
  calledNumbersWithLetter: string[];
  winners: Winner[];
  autoCall: boolean;
  callInterval: number;
  callTimer: number | null;
  startTime: number | null;
  pattern: string | null;
}

interface Winner {
  playerId: string;
  playerName: string;
  pattern: string;
  amount: number;
  timestamp: number;
}

interface ChatMessage {
  sender: string;
  text: string;
  timestamp: number;
}

class BingoServer {
  private players: Map<string, Player> = new Map();
  private games: Map<string, Game> = new Map();
  private activeGame: Game | null = null;
  private chatHistory: ChatMessage[] = [];
  private adminPassword = "asse2123";
  
  // Game configurations
  private gameConfigs = {
    '75ball': { range: 75, columns: 5, patterns: ['row', 'column', 'diagonal', 'four-corners', 'full-house'] },
    '90ball': { range: 90, columns: 9, patterns: ['one-line', 'two-lines', 'full-house'] },
    '30ball': { range: 30, columns: 3, patterns: ['full-house'] },
    '50ball': { range: 50, columns: 5, patterns: ['row', 'column', 'diagonal', 'four-corners', 'full-house'] },
    'pattern': { range: 75, columns: 5, patterns: ['x-pattern', 'frame', 'postage-stamp', 'small-diamond'] },
    'coverall': { range: 90, columns: 9, patterns: ['full-board'] }
  };

  constructor() {
    // Start cleanup interval
    setInterval(() => this.cleanupInactivePlayers(), 60000); // Every minute
  }

  handleRequest(req: Request): Response {
    const upgrade = req.headers.get("upgrade") || "";
    if (upgrade.toLowerCase() != "websocket") {
      return new Response("Not a WebSocket request", { status: 400 });
    }

    const { socket, response } = Deno.upgradeWebSocket(req);
    const playerId = v4.generate();

    socket.onopen = () => {
      console.log(`Player connected: ${playerId}`);
      
      // Create initial player object
      const player: Player = {
        id: playerId,
        ws: socket,
        name: '',
        phone: '',
        stake: 25,
        boardId: 1,
        boardNumbers: [],
        status: 'waiting',
        markedNumbers: new Set(),
        balance: 0,
        isAdmin: false,
        lastActivity: Date.now()
      };
      
      this.players.set(playerId, player);
      
      // Send welcome message
      this.sendToPlayer(playerId, {
        type: 'welcome',
        playerId: playerId,
        timestamp: Date.now()
      });
      
      // Send current game state if exists
      if (this.activeGame) {
        this.sendGameState(playerId);
      }
      
      // Send player list
      this.broadcastPlayerList();
    };

    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        this.handleMessage(playerId, data);
      } catch (error) {
        console.error("Error parsing message:", error);
      }
    };

    socket.onclose = () => {
      console.log(`Player disconnected: ${playerId}`);
      this.handlePlayerDisconnect(playerId);
    };

    socket.onerror = (error) => {
      console.error(`WebSocket error for player ${playerId}:`, error);
    };

    return response;
  }

  private handleMessage(playerId: string, data: any) {
    const player = this.players.get(playerId);
    if (!player) return;
    
    // Update last activity
    player.lastActivity = Date.now();
    
    switch(data.type) {
      case 'admin_auth':
        this.handleAdminAuth(playerId, data.password);
        break;
        
      case 'player_info':
        this.handlePlayerInfo(playerId, data);
        break;
        
      case 'player_ready':
        this.handlePlayerReady(playerId, data.status);
        break;
        
      case 'player_leave':
        this.handlePlayerLeave(playerId);
        break;
        
      case 'claim_bingo':
        this.handleClaimBingo(playerId, data.pattern, data.markedNumbers);
        break;
        
      case 'chat_message':
        this.handleChatMessage(playerId, data.message);
        break;
        
      case 'start_game':
        if (player.isAdmin) this.startGame(data);
        break;
        
      case 'stop_game':
        if (player.isAdmin) this.stopGame();
        break;
        
      case 'call_number':
        if (player.isAdmin) this.callNumber();
        break;
        
      case 'toggle_auto_call':
        if (player.isAdmin) this.toggleAutoCall(data.autoCall);
        break;
        
      case 'announcement':
        if (player.isAdmin) this.sendAnnouncement(data.message);
        break;
        
      case 'kick_player':
        if (player.isAdmin) this.kickPlayer(data.playerId);
        break;
        
      case 'ping':
        this.sendToPlayer(playerId, { type: 'pong' });
        break;
    }
  }

  private handleAdminAuth(playerId: string, password: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    
    if (password === this.adminPassword) {
      player.isAdmin = true;
      this.sendToPlayer(playerId, { type: 'admin_auth_success' });
      console.log(`Player ${playerId} authenticated as admin`);
    }
  }

  private handlePlayerInfo(playerId: string, data: any) {
    const player = this.players.get(playerId);
    if (!player) return;
    
    player.name = data.name;
    player.phone = data.phone;
    player.stake = data.stake || 25;
    player.boardId = data.boardId || 1;
    player.status = 'waiting';
    
    // Generate board numbers if game is active
    if (this.activeGame && this.activeGame.status === 'running') {
      this.generateBoardNumbers(player);
    }
    
    // Notify other players
    this.broadcast({
      type: 'player_joined',
      playerName: player.name,
      players: this.getPlayerList()
    }, playerId);
    
    // Send updated game state
    this.sendGameState(playerId);
  }

  private handlePlayerReady(playerId: string, status: string) {
    const player = this.players.get(playerId);
    if (!player || !this.activeGame) return;
    
    player.status = status as Player['status'];
    
    // If game is running and player is ready, generate board and set to playing
    if (this.activeGame.status === 'running' && status === 'ready') {
      player.status = 'playing';
      this.generateBoardNumbers(player);
    }
    
    this.broadcast({
      type: 'player_ready',
      playerName: player.name,
      players: this.getPlayerList()
    });
  }

  private handlePlayerLeave(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    
    // Notify other players
    this.broadcast({
      type: 'player_left',
      playerName: player.name,
      players: this.getPlayerList()
    }, playerId);
    
    // Remove player
    this.players.delete(playerId);
    player.ws.close();
  }

  private handleClaimBingo(playerId: string, pattern: string, markedNumbers: number[]) {
    const player = this.players.get(playerId);
    if (!player || !this.activeGame || this.activeGame.status !== 'running') return;
    
    // Verify the bingo claim
    const isValid = this.verifyBingo(player, pattern, markedNumbers);
    
    if (isValid) {
      // Calculate prize
      const activePlayers = Array.from(this.players.values())
        .filter(p => p.status === 'playing').length;
      const prize = Math.floor(activePlayers * this.activeGame.stake * 0.8);
      
      // Update player balance
      player.balance += prize;
      player.status = 'won';
      
      // Add to winners
      const winner: Winner = {
        playerId: playerId,
        playerName: player.name,
        pattern: pattern,
        amount: prize,
        timestamp: Date.now()
      };
      
      this.activeGame.winners.push(winner);
      
      // Broadcast winner
      this.broadcast({
        type: 'winner',
        winner: winner
      });
      
      // Check if game should end
      this.checkGameEnd();
    } else {
      // Invalid claim - mark player as lost
      player.status = 'lost';
      this.sendToPlayer(playerId, {
        type: 'error',
        message: 'የማሸነፍ ማረጋገጫ አልተሳካም!'
      });
    }
  }

  private handleChatMessage(playerId: string, text: string) {
    const player = this.players.get(playerId);
    if (!player || text.trim().length === 0) return;
    
    const message: ChatMessage = {
      sender: player.name,
      text: text.trim(),
      timestamp: Date.now()
    };
    
    this.chatHistory.push(message);
    
    // Keep only last 100 messages
    if (this.chatHistory.length > 100) {
      this.chatHistory.shift();
    }
    
    this.broadcast({
      type: 'chat_message',
      message: message
    });
  }

  private startGame(data: any) {
    // End current game if exists
    if (this.activeGame) {
      this.stopGame();
    }
    
    // Create new game
    const game: Game = {
      id: v4.generate(),
      type: data.gameType || '75ball',
      status: 'waiting',
      stake: data.stake || 25,
      maxPlayers: data.maxPlayers || 90,
      currentNumber: null,
      currentLetter: null,
      calledNumbers: [],
      calledNumbersWithLetter: [],
      winners: [],
      autoCall: false,
      callInterval: 7000,
      callTimer: null,
      startTime: null,
      pattern: data.gameType === 'pattern' ? this.getRandomPattern() : null
    };
    
    this.activeGame = game;
    this.games.set(game.id, game);
    
    // Set all ready players to playing
    Array.from(this.players.values()).forEach(player => {
      if (player.status === 'ready') {
        player.status = 'playing';
        this.generateBoardNumbers(player);
      }
    });
    
    // Start game after 10 seconds
    setTimeout(() => {
      if (this.activeGame && this.activeGame.status === 'waiting') {
        this.activeGame.status = 'running';
        this.activeGame.startTime = Date.now();
        
        // Start auto-call if enabled
        if (this.activeGame.autoCall) {
          this.startAutoCall();
        }
        
        this.broadcastGameState();
        this.broadcast({
          type: 'game_started',
          game: this.getGameState()
        });
      }
    }, 10000);
    
    this.broadcastGameState();
  }

  private stopGame() {
    if (!this.activeGame) return;
    
    this.activeGame.status = 'finished';
    
    // Stop auto-call timer
    if (this.activeGame.callTimer) {
      clearInterval(this.activeGame.callTimer);
      this.activeGame.callTimer = null;
    }
    
    // Reset player statuses
    Array.from(this.players.values()).forEach(player => {
      if (player.status === 'playing' || player.status === 'won' || player.status === 'lost') {
        player.status = 'waiting';
        player.markedNumbers.clear();
      }
    });
    
    this.broadcast({
      type: 'game_stopped'
    });
    
    this.broadcastGameState();
  }

  private callNumber() {
    if (!this.activeGame || this.activeGame.status !== 'running') return;
    
    const config = this.gameConfigs[this.activeGame.type as keyof typeof this.gameConfigs];
    if (!config) return;
    
    // Generate random number that hasn't been called
    let number: number;
    do {
      number = Math.floor(Math.random() * config.range) + 1;
    } while (this.activeGame.calledNumbers.includes(number));
    
    // Determine letter for BINGO games
    let letter: string | null = null;
    if (this.activeGame.type === '75ball' || this.activeGame.type === '50ball' || this.activeGame.type === 'pattern') {
      const columnSize = this.activeGame.type === '75ball' || this.activeGame.type === 'pattern' ? 15 : 10;
      const columnIndex = Math.floor((number - 1) / columnSize);
      const letters = 'BINGO';
      letter = letters[Math.min(columnIndex, 4)];
    }
    
    this.activeGame.currentNumber = number;
    this.activeGame.currentLetter = letter;
    this.activeGame.calledNumbers.push(number);
    
    const displayNumber = letter ? `${letter}-${number}` : number.toString();
    this.activeGame.calledNumbersWithLetter.push(displayNumber);
    
    // Broadcast called number
    this.broadcast({
      type: 'number_called',
      number: number,
      letter: letter,
      displayNumber: displayNumber
    });
    
    // Check for winners
    this.checkForWinners();
  }

  private toggleAutoCall(autoCall: boolean) {
    if (!this.activeGame) return;
    
    this.activeGame.autoCall = autoCall;
    
    if (autoCall && this.activeGame.status === 'running') {
      this.startAutoCall();
    } else if (this.activeGame.callTimer) {
      clearInterval(this.activeGame.callTimer);
      this.activeGame.callTimer = null;
    }
    
    this.broadcastGameState();
  }

  private startAutoCall() {
    if (!this.activeGame || this.activeGame.callTimer) return;
    
    this.activeGame.callTimer = setInterval(() => {
      this.callNumber();
    }, this.activeGame.callInterval);
  }

  private sendAnnouncement(message: string) {
    if (message.trim().length === 0) return;
    
    this.broadcast({
      type: 'announcement',
      message: message.trim()
    });
  }

  private kickPlayer(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    
    this.sendToPlayer(playerId, {
      type: 'error',
      message: 'ከጨዋታ ተሰናብተዋል!'
    });
    
    this.handlePlayerLeave(playerId);
  }

  private verifyBingo(player: Player, claimedPattern: string, markedNumbers: number[]): boolean {
    // Convert marked numbers to array and sort
    const playerMarked = Array.from(player.markedNumbers).sort((a, b) => a - b);
    const claimedSorted = [...markedNumbers].sort((a, b) => a - b);
    
    // Check if marked numbers match
    if (playerMarked.length !== claimedSorted.length) return false;
    
    for (let i = 0; i < playerMarked.length; i++) {
      if (playerMarked[i] !== claimedSorted[i]) return false;
    }
    
    // Verify pattern based on game type
    if (!this.activeGame) return false;
    
    const config = this.gameConfigs[this.activeGame.type as keyof typeof this.gameConfigs];
    if (!config) return false;
    
    // Check if claimed pattern is valid for this game type
    if (!config.patterns.includes(claimedPattern)) return false;
    
    // Additional pattern verification would go here
    // This is simplified - implement full pattern verification
    
    return true;
  }

  private checkForWinners() {
    if (!this.activeGame) return;
    
    // Check each playing player for winning patterns
    Array.from(this.players.values()).forEach(player => {
      if (player.status === 'playing') {
        const pattern = this.checkPlayerWinPattern(player);
        if (pattern) {
          this.handleClaimBingo(player.id, pattern, Array.from(player.markedNumbers));
        }
      }
    });
  }

  private checkPlayerWinPattern(player: Player): string | null {
    if (!this.activeGame) return null;
    
    // Simplified pattern checking
    // Implement full pattern checking based on game type
    
    return null;
  }

  private checkGameEnd() {
    if (!this.activeGame) return;
    
    // Check if all players have won or lost
    const activePlayers = Array.from(this.players.values())
      .filter(p => p.status === 'playing').length;
    
    if (activePlayers === 0) {
      // All players have either won or lost
      this.stopGame();
    }
  }

  private generateBoardNumbers(player: Player) {
    if (!this.activeGame) return;
    
    const config = this.gameConfigs[this.activeGame.type as keyof typeof this.gameConfigs];
    if (!config) return;
    
    const numbers: number[] = [];
    
    switch(this.activeGame.type) {
      case '75ball':
      case '50ball':
      case 'pattern':
        // Generate 5x5 board with numbers in columns
        const columnSize = this.activeGame.type === '75ball' || this.activeGame.type === 'pattern' ? 15 : 10;
        const columnRanges = Array.from({length: 5}, (_, i) => [
          i * columnSize + 1,
          (i + 1) * columnSize
        ]);
        
        columnRanges.forEach(([min, max]) => {
          const columnNumbers = new Set<number>();
          while (columnNumbers.size < 5) {
            columnNumbers.add(Math.floor(Math.random() * (max - min + 1)) + min);
          }
          numbers.push(...Array.from(columnNumbers));
        });
        break;
        
      case '90ball':
        // Generate 9x3 board
        for (let i = 0; i < 9; i++) {
          const min = i * 10 + 1;
          const max = (i + 1) * 10;
          const columnNumbers = new Set<number>();
          while (columnNumbers.size < 3) {
            columnNumbers.add(Math.floor(Math.random() * (max - min + 1)) + min);
          }
          numbers.push(...Array.from(columnNumbers));
        }
        break;
        
      case '30ball':
        // Generate 3x3 board
        while (numbers.length < 9) {
          const num = Math.floor(Math.random() * 30) + 1;
          if (!numbers.includes(num)) {
            numbers.push(num);
          }
        }
        break;
        
      case 'coverall':
        // Generate 9x5 board with 45 unique numbers
        while (numbers.length < 45) {
          const num = Math.floor(Math.random() * 90) + 1;
          if (!numbers.includes(num)) {
            numbers.push(num);
          }
        }
        break;
    }
    
    player.boardNumbers = numbers;
  }

  private getRandomPattern(): string {
    const patterns = ['x-pattern', 'frame', 'postage-stamp', 'small-diamond'];
    return patterns[Math.floor(Math.random() * patterns.length)];
  }

  private getPlayerList() {
    return Array.from(this.players.values()).map(p => ({
      id: p.id,
      name: p.name,
      phone: p.phone,
      stake: p.stake,
      status: p.status,
      balance: p.balance,
      isAdmin: p.isAdmin
    }));
  }

  private getGameState() {
    if (!this.activeGame) return null;
    
    return {
      id: this.activeGame.id,
      type: this.activeGame.type,
      status: this.activeGame.status,
      stake: this.activeGame.stake,
      maxPlayers: this.activeGame.maxPlayers,
      currentNumber: this.activeGame.currentNumber,
      currentLetter: this.activeGame.currentLetter,
      calledNumbers: this.activeGame.calledNumbers,
      calledNumbersWithLetter: this.activeGame.calledNumbersWithLetter,
      winners: this.activeGame.winners,
      autoCall: this.activeGame.autoCall,
      callInterval: this.activeGame.callInterval,
      startTime: this.activeGame.startTime,
      pattern: this.activeGame.pattern,
      playerCount: this.players.size,
      activePlayerCount: Array.from(this.players.values()).filter(p => p.status === 'playing').length
    };
  }

  private sendGameState(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    
    this.sendToPlayer(playerId, {
      type: 'game_state',
      state: this.getGameState()
    });
    
    this.sendToPlayer(playerId, {
      type: 'player_list',
      players: this.getPlayerList()
    });
  }

  private broadcastGameState() {
    const gameState = this.getGameState();
    if (!gameState) return;
    
    this.broadcast({
      type: 'game_state',
      state: gameState
    });
  }

  private broadcast(message: any, excludePlayerId?: string) {
    this.players.forEach((player, playerId) => {
      if (playerId !== excludePlayerId && player.ws.readyState === WebSocket.OPEN) {
        this.sendToPlayer(playerId, message);
      }
    });
  }

  private sendToPlayer(playerId: string, message: any) {
    const player = this.players.get(playerId);
    if (!player || player.ws.readyState !== WebSocket.OPEN) return;
    
    try {
      player.ws.send(JSON.stringify(message));
    } catch (error) {
      console.error(`Error sending to player ${playerId}:`, error);
    }
  }

  private handlePlayerDisconnect(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    
    // Notify other players
    this.broadcast({
      type: 'player_left',
      playerName: player.name,
      players: this.getPlayerList()
    }, playerId);
    
    // Remove player
    this.players.delete(playerId);
  }

  private cleanupInactivePlayers() {
    const now = Date.now();
    const timeout = 5 * 60 * 1000; // 5 minutes
    
    this.players.forEach((player, playerId) => {
      if (now - player.lastActivity > timeout) {
        console.log(`Removing inactive player: ${playerId}`);
        this.handlePlayerDisconnect(playerId);
      }
    });
  }
}

// Create server instance
const server = new BingoServer();

// Start server
serve((req) => server.handleRequest(req), { port: 8080 });
console.log("WebSocket server running on ws://localhost:8080");