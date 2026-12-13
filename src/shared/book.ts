// An opening book for game review: well-known lines by name, written in SAN and checked for legality by tests/review.test.ts.
// A move is "book" while the game so far is a prefix of one of these lines. It is a reference set for naming openings and
// marking theory, not a statement that every line is best play.
import { parseFen, makeFen } from 'chessops/fen';
import { Chess } from 'chessops/chess';
import { parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';

export const BOOK_LINES: [name: string, san: string][] = [
  // Generic names for the first moves
  ["King's Pawn Opening", 'e4'], ['Open Game', 'e4 e5'], ["King's Knight Opening", 'e4 e5 Nf3'], ["King's Knight Opening, Normal", 'e4 e5 Nf3 Nc6'],
  ["Queen's Pawn Opening", 'd4'], ["Queen's Pawn Game", 'd4 d5'], ["Queen's Pawn Game, Zukertort", 'd4 d5 Nf3'], ['Zukertort Opening', 'Nf3'],
  ['Indian Game, Knights', 'd4 Nf6 Nf3'], ['Indian Game', 'd4 Nf6 c4'], ['East Indian', 'd4 Nf6 c4 g6'], ['Indian Game, e6', 'd4 Nf6 c4 e6'],
  ['Sicilian, Open', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3'],
  // 1.e4 e5
  ['Italian Game', 'e4 e5 Nf3 Nc6 Bc4'],
  ['Italian Game, Giuoco Piano', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O'],
  ['Italian Game, Giuoco Pianissimo', 'e4 e5 Nf3 Nc6 Bc4 Bc5 d3 Nf6 O-O d6 c3 a6'],
  ['Italian Game, Evans Gambit', 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4'],
  ['Two Knights Defence', 'e4 e5 Nf3 Nc6 Bc4 Nf6 d3 Be7 O-O O-O'],
  ['Two Knights Defence, Fried Liver Attack', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7 Kxf7'],
  ['Two Knights Defence, Main Line', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5+ c6 dxc6 bxc6 Be2 h6 Nf3 e4 Ne5'],
  ['Two Knights Defence, Traxler', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 Bc5'],
  ['Hungarian Defence', 'e4 e5 Nf3 Nc6 Bc4 Be7 d4 d6'],
  ['Ruy Lopez', 'e4 e5 Nf3 Nc6 Bb5'],
  ['Ruy Lopez, Morphy Defence', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3'],
  ['Ruy Lopez, Closed, Chigorin', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Na5 Bc2 c5 d4 Qc7'],
  ['Ruy Lopez, Breyer', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7'],
  ['Ruy Lopez, Zaitsev', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Bb7 d4 Re8'],
  ['Ruy Lopez, Marshall Attack', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O c3 d5 exd5 Nxd5 Nxe5 Nxe5 Rxe5 c6'],
  ['Ruy Lopez, Anti-Marshall', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 O-O a4'],
  ['Ruy Lopez, Berlin Defence', 'e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6 Bxc6 dxc6 dxe5 Nf5 Qxd8+ Kxd8'],
  ['Ruy Lopez, Berlin, d3', 'e4 e5 Nf3 Nc6 Bb5 Nf6 d3 Bc5 c3 O-O O-O d6'],
  ['Ruy Lopez, Exchange Variation', 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6 O-O f6 d4'],
  ['Ruy Lopez, Open', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Nxe4 d4 b5 Bb3 d5 dxe5 Be6'],
  ['Ruy Lopez, Schliemann', 'e4 e5 Nf3 Nc6 Bb5 f5 Nc3 fxe4 Nxe4 d5'],
  ['Ruy Lopez, Steinitz Defence', 'e4 e5 Nf3 Nc6 Bb5 d6 d4 Bd7 Nc3 Nf6'],
  ['Ruy Lopez, Cozio Defence', 'e4 e5 Nf3 Nc6 Bb5 Nge7 c3 d6'],
  ['Scotch Game', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6 e5 Qe7 Qe2 Nd5 c4'],
  ['Scotch Game, Classical', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Bc5 Be3 Qf6 c3 Nge7'],
  ['Scotch Gambit', 'e4 e5 Nf3 Nc6 d4 exd4 Bc4 Nf6 e5 d5'],
  ['Göring Gambit', 'e4 e5 Nf3 Nc6 d4 exd4 c3 dxc3 Nxc3'],
  ['Ponziani Opening', 'e4 e5 Nf3 Nc6 c3 Nf6 d4 Nxe4'],
  ['Four Knights Game', 'e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5 Bb4 O-O O-O d3 d6'],
  ['Four Knights, Scotch', 'e4 e5 Nf3 Nc6 Nc3 Nf6 d4 exd4 Nxd4 Bb4 Nxc6 bxc6 Bd3 d5'],
  ['Four Knights, Rubinstein', 'e4 e5 Nf3 Nc6 Nc3 Nf6 Bb5 Nd4'],
  ['Three Knights Game', 'e4 e5 Nf3 Nc6 Nc3 g6'],
  ['Petrov Defence', 'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5 Bd3 Nc6 O-O Be7'],
  ['Petrov Defence, Three Knights', 'e4 e5 Nf3 Nf6 Nc3 Bb4'],
  ['Petrov Defence, Steinitz', 'e4 e5 Nf3 Nf6 d4 Nxe4 Bd3 d5 Nxe5'],
  ['Philidor Defence', 'e4 e5 Nf3 d6 d4 Nf6 Nc3 Nbd7 Bc4 Be7 O-O O-O'],
  ['Philidor Defence, Exchange', 'e4 e5 Nf3 d6 d4 exd4 Nxd4 Nf6 Nc3 Be7'],
  ['Latvian Gambit', 'e4 e5 Nf3 f5 Nxe5 Qf6 d4 d6'],
  ['Elephant Gambit', 'e4 e5 Nf3 d5 exd5 e4'],
  ['Damiano Defence', 'e4 e5 Nf3 f6 Nxe5'],
  ['Vienna Game', 'e4 e5 Nc3 Nf6 f4 d5 fxe5 Nxe4 Nf3'],
  ['Vienna Game, Frankenstein-Dracula', 'e4 e5 Nc3 Nf6 Bc4 Nxe4 Qh5 Nd6 Bb3 Nc6'],
  ['Vienna Game, Mieses', 'e4 e5 Nc3 Nf6 g3 d5 exd5 Nxd5 Bg2'],
  ['Vienna Game, Max Lange', 'e4 e5 Nc3 Nc6 Bc4 Bc5 Qg4'],
  ["King's Gambit Accepted", 'e4 e5 f4 exf4 Nf3 g5 h4 g4 Ne5'],
  ["King's Gambit, Fischer Defence", 'e4 e5 f4 exf4 Nf3 d6 d4 g5'],
  ["King's Gambit, Modern Defence", 'e4 e5 f4 exf4 Nf3 d5 exd5 Nf6'],
  ["King's Gambit Declined, Classical", 'e4 e5 f4 Bc5 Nf3 d6 c3'],
  ["King's Gambit, Falkbeer Countergambit", 'e4 e5 f4 d5 exd5 e4'],
  ["Bishop's Opening", 'e4 e5 Bc4 Nf6 d3 c6 Nf3 d5 Bb3'],
  ['Centre Game', 'e4 e5 d4 exd4 Qxd4 Nc6 Qe3 Nf6'],
  ['Danish Gambit', 'e4 e5 d4 exd4 c3 dxc3 Bc4 cxb2 Bxb2'],
  ['Portuguese Opening', 'e4 e5 Bb5'],
  // Sicilian
  ['Sicilian Defence', 'e4 c5'],
  ['Sicilian, Najdorf', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6'],
  ['Sicilian, Najdorf, English Attack', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7 Qd2 O-O O-O-O'],
  ['Sicilian, Najdorf, 6.Bg5', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Bg5 e6 f4 Be7 Qf3 Qc7 O-O-O Nbd7'],
  ['Sicilian, Najdorf, Poisoned Pawn', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Bg5 e6 f4 Qb6 Qd2 Qxb2'],
  ['Sicilian, Najdorf, 6.Be2', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be2 e5 Nb3 Be7 O-O O-O'],
  ['Sicilian, Najdorf, 6.h3', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 h3 e5 Nde2 h5'],
  ['Sicilian, Dragon', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 O-O Qd2 Nc6 Bc4 Bd7 O-O-O Rc8 Bb3'],
  ['Sicilian, Dragon, Yugoslav 9.O-O-O', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 O-O Qd2 Nc6 O-O-O d5'],
  ['Sicilian, Accelerated Dragon', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6 c4 Bg7 Be3 Nf6 Nc3 O-O Be2 d6'],
  ['Sicilian, Classical', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 Nc6 Bg5 e6 Qd2 a6 O-O-O'],
  ['Sicilian, Scheveningen', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 e6 g4 h6 h4'],
  ['Sicilian, Sveshnikov', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5 Ndb5 d6 Bg5 a6 Na3 b5 Bxf6 gxf6 Nd5 f5'],
  ['Sicilian, Kalashnikov', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 e5 Nb5 d6 c4 Be7'],
  ['Sicilian, Taimanov', 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6 Nc3 Qc7 Be3 a6 Qd2 Nf6 O-O-O'],
  ['Sicilian, Kan', 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 a6 Bd3 Nf6 O-O Qc7 Qe2 d6'],
  ['Sicilian, Four Knights', 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nf6 Nc3 Nc6 Nxc6 bxc6 e5 Nd5'],
  ['Sicilian, Rossolimo', 'e4 c5 Nf3 Nc6 Bb5 g6 O-O Bg7 Re1 e5 b4'],
  ['Sicilian, Moscow', 'e4 c5 Nf3 d6 Bb5+ Bd7 Bxd7+ Qxd7 O-O Nc6 c3 Nf6 d4'],
  ['Sicilian, Alapin', 'e4 c5 c3 Nf6 e5 Nd5 d4 cxd4 Nf3 Nc6 cxd4 d6'],
  ['Sicilian, Alapin, 2...d5', 'e4 c5 c3 d5 exd5 Qxd5 d4 Nf6 Nf3 e6'],
  ['Sicilian, Closed', 'e4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7 d3 d6 f4 e6 Nf3 Nge7 O-O O-O'],
  ['Sicilian, Grand Prix Attack', 'e4 c5 Nc3 Nc6 f4 g6 Nf3 Bg7 Bb5 Nd4'],
  ['Sicilian, Smith-Morra Gambit', 'e4 c5 d4 cxd4 c3 dxc3 Nxc3 Nc6 Nf3 d6 Bc4 e6 O-O Nf6 Qe2 Be7 Rd1 e5'],
  ['Sicilian, Wing Gambit', 'e4 c5 b4 cxb4 a3'],
  ['Sicilian, Hyperaccelerated Dragon', 'e4 c5 Nf3 g6 d4 cxd4 Nxd4 Nc6'],
  ['Sicilian, Löwenthal', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 e5 Nb5 a6 Nd6+ Bxd6 Qxd6 Qf6'],
  ['Sicilian, Pin Variation', 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nf6 Nc3 Bb4'],
  ['Sicilian, Nyezhmetdinov-Rossolimo', 'e4 c5 Nf3 Nc6 Bb5 e6 O-O Nge7 c3 a6 Ba4 b5 Bc2'],
  // French, Caro-Kann, Scandinavian, Pirc, Modern, Alekhine
  ['French Defence', 'e4 e6 d4 d5'],
  ['French, Advance', 'e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6 a3 c4'],
  ['French, Advance, Milner-Barry', 'e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3 Qb6 Bd3 cxd4 cxd4 Bd7 O-O Nxd4 Nxd4 Qxd4 Nc3'],
  ['French, Winawer', 'e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3 Bxc3+ bxc3 Ne7 Qg4 Qc7'],
  ['French, Classical', 'e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7 e5 Nfd7 Bxe7 Qxe7 f4 O-O Nf3 c5'],
  ['French, Steinitz', 'e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 f4 c5 Nf3 Nc6 Be3'],
  ['French, MacCutcheon', 'e4 e6 d4 d5 Nc3 Nf6 Bg5 Bb4 e5 h6 Bd2 Bxc3 bxc3 Ne4'],
  ['French, Rubinstein', 'e4 e6 d4 d5 Nc3 dxe4 Nxe4 Nd7 Nf3 Ngf6 Nxf6+ Nxf6'],
  ['French, Tarrasch', 'e4 e6 d4 d5 Nd2 c5 exd5 Qxd5 Ngf3 cxd4 Bc4 Qd6 O-O Nf6'],
  ['French, Tarrasch, Closed', 'e4 e6 d4 d5 Nd2 Nf6 e5 Nfd7 Bd3 c5 c3 Nc6 Ne2'],
  ['French, Exchange', 'e4 e6 d4 d5 exd5 exd5 Nf3 Nf6 Bd3 Bd6 O-O O-O'],
  ['Caro-Kann Defence', 'e4 c6 d4 d5'],
  ['Caro-Kann, Classical', 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6 Nf3 Nd7 h5 Bh7 Bd3 Bxd3 Qxd3'],
  ['Caro-Kann, Karpov', 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nd7 Ng5 Ngf6 Bd3 e6 N1f3 Bd6 Qe2 h6'],
  ['Caro-Kann, Bronstein-Larsen', 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Nf6 Nxf6+ gxf6'],
  ['Caro-Kann, Advance', 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5 Be3'],
  ['Caro-Kann, Advance, Short', 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 Nd7 O-O'],
  ['Caro-Kann, Exchange', 'e4 c6 d4 d5 exd5 cxd5 Bd3 Nc6 c3 Nf6 Bf4 Bg4 Qb3'],
  ['Caro-Kann, Panov-Botvinnik', 'e4 c6 d4 d5 exd5 cxd5 c4 Nf6 Nc3 e6 Nf3 Bb4'],
  ['Caro-Kann, Two Knights', 'e4 c6 Nc3 d5 Nf3 Bg4 h3 Bxf3 Qxf3 e6'],
  ['Caro-Kann, Fantasy', 'e4 c6 d4 d5 f3 dxe4 fxe4 e5 Nf3'],
  ['Scandinavian Defence', 'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6 Bc4 Bf5 Bd2 e6'],
  ['Scandinavian, Qd6', 'e4 d5 exd5 Qxd5 Nc3 Qd6 d4 Nf6 Nf3 a6'],
  ['Scandinavian, Modern', 'e4 d5 exd5 Nf6 d4 Nxd5 Nf3 g6'],
  ['Scandinavian, Icelandic Gambit', 'e4 d5 exd5 Nf6 c4 e6 dxe6 Bxe6'],
  ['Pirc Defence', 'e4 d6 d4 Nf6 Nc3 g6 Nf3 Bg7 Be2 O-O O-O c6'],
  ['Pirc, Austrian Attack', 'e4 d6 d4 Nf6 Nc3 g6 f4 Bg7 Nf3 O-O Bd3 Na6'],
  ['Pirc, 150 Attack', 'e4 d6 d4 Nf6 Nc3 g6 Be3 c6 Qd2 b5'],
  ['Modern Defence', 'e4 g6 d4 Bg7 Nc3 d6 Be3 a6 Qd2 b5'],
  ["Alekhine's Defence", 'e4 Nf6 e5 Nd5 d4 d6 Nf3 Bg4 Be2 e6 O-O Be7 c4 Nb6'],
  ["Alekhine's Defence, Four Pawns", 'e4 Nf6 e5 Nd5 d4 d6 c4 Nb6 f4 dxe5 fxe5 Nc6'],
  ["Alekhine's Defence, Exchange", 'e4 Nf6 e5 Nd5 d4 d6 c4 Nb6 exd6 cxd6 Nc3 g6'],
  ['Owen Defence', 'e4 b6 d4 Bb7 Bd3 e6 Nf3 c5'],
  ['Nimzowitsch Defence', 'e4 Nc6 Nf3 d6 d4 Nf6 Nc3 Bg4'],
  ['St. George Defence', 'e4 a6 d4 b5'],
  // 1.d4 d5
  ["Queen's Gambit", 'd4 d5 c4'],
  ["Queen's Gambit Declined", 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6'],
  ["Queen's Gambit Declined, Orthodox", 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 Nbd7 Rc1 c6 Bd3 dxc4 Bxc4 Nd5'],
  ["Queen's Gambit Declined, Lasker", 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 Ne4 Bxe7 Qxe7'],
  ["Queen's Gambit Declined, Exchange", 'd4 d5 c4 e6 Nc3 Nf6 cxd5 exd5 Bg5 c6 e3 Be7 Bd3 Nbd7 Qc2 O-O Nge2'],
  ["Queen's Gambit Declined, Ragozin", 'd4 d5 c4 e6 Nc3 Nf6 Nf3 Bb4 cxd5 exd5 Bg5'],
  ["Queen's Gambit Declined, Vienna", 'd4 d5 c4 e6 Nc3 Nf6 Nf3 Bb4 Bg5 dxc4 e4 c5'],
  ["Queen's Gambit Declined, 5.Bf4", 'd4 d5 c4 e6 Nc3 Nf6 Nf3 Be7 Bf4 O-O e3 c5 dxc5 Bxc5'],
  ["Queen's Gambit Declined, Tarrasch", 'd4 d5 c4 e6 Nc3 c5 cxd5 exd5 Nf3 Nc6 g3 Nf6 Bg2 Be7 O-O O-O'],
  ["Queen's Gambit Declined, Albin Countergambit", 'd4 d5 c4 e5 dxe5 d4 Nf3 Nc6 g3'],
  ["Queen's Gambit Accepted", 'd4 d5 c4 dxc4 Nf3 Nf6 e3 e6 Bxc4 c5 O-O a6'],
  ["Queen's Gambit Accepted, Central", 'd4 d5 c4 dxc4 e4 e5 Nf3 exd4 Bxc4'],
  ['Slav Defence', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5 e3 e6 Bxc4 Bb4 O-O O-O'],
  ['Slav, Exchange', 'd4 d5 c4 c6 cxd5 cxd5 Nc3 Nf6 Bf4 Nc6 e3'],
  ['Slav, Chebanenko', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 a6'],
  ['Semi-Slav Defence', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 e6 e3 Nbd7 Bd3 dxc4 Bxc4 b5 Bd3 Bb7'],
  ['Semi-Slav, Botvinnik', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 e6 Bg5 dxc4 e4 b5 e5 h6 Bh4 g5'],
  ['Semi-Slav, Moscow', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 e6 Bg5 h6 Bxf6 Qxf6'],
  ['Semi-Slav, Anti-Meran', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 e6 e3 Nbd7 Qc2 Bd6'],
  ['Chigorin Defence', 'd4 d5 c4 Nc6 Nc3 dxc4 Nf3 Nf6'],
  ['Baltic Defence', 'd4 d5 c4 Bf5'],
  ['London System', 'd4 d5 Nf3 Nf6 Bf4 e6 e3 c5 c3 Nc6 Nbd2 Bd6 Bg3 O-O Bd3'],
  ['London System, 2.Bf4', 'd4 d5 Bf4 Nf6 e3 c5 c3 Nc6 Nd2 e6 Ngf3 Bd6 Bg3'],
  ['London System vs King\'s Indian', 'd4 Nf6 Nf3 g6 Bf4 Bg7 e3 O-O Be2 d6 h3'],
  ['Colle System', 'd4 d5 Nf3 Nf6 e3 e6 Bd3 c5 c3 Nc6 Nbd2 Bd6 O-O O-O'],
  ['Torre Attack', 'd4 Nf6 Nf3 e6 Bg5 c5 e3 h6 Bh4'],
  ['Trompowsky Attack', 'd4 Nf6 Bg5 Ne4 Bf4 c5 f3 Qa5+ c3 Nf6'],
  ['Jobava London', 'd4 d5 Nc3 Nf6 Bf4 e6 e3 Bb4'],
  ['Blackmar-Diemer Gambit', 'd4 d5 e4 dxe4 Nc3 Nf6 f3 exf3 Nxf3'],
  ['Stonewall Attack', 'd4 d5 e3 Nf6 Bd3 e6 f4'],
  ['Richter-Veresov Attack', 'd4 d5 Nc3 Nf6 Bg5 Nbd7 Nf3 g6'],
  // 1.d4 Nf6 Indian defences
  ['Indian Defence', 'd4 Nf6'],
  ['Nimzo-Indian Defence', 'd4 Nf6 c4 e6 Nc3 Bb4'],
  ['Nimzo-Indian, Rubinstein', 'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5 Nf3 c5 O-O Nc6 a3 Bxc3 bxc3 dxc4 Bxc4 Qc7'],
  ['Nimzo-Indian, Classical', 'd4 Nf6 c4 e6 Nc3 Bb4 Qc2 O-O a3 Bxc3+ Qxc3 b6 Bg5 Bb7'],
  ['Nimzo-Indian, Sämisch', 'd4 Nf6 c4 e6 Nc3 Bb4 a3 Bxc3+ bxc3 c5 f3 d5'],
  ['Nimzo-Indian, Kasparov', 'd4 Nf6 c4 e6 Nc3 Bb4 Nf3 c5 g3 cxd4 Nxd4 O-O Bg2 d5'],
  ['Nimzo-Indian, Leningrad', 'd4 Nf6 c4 e6 Nc3 Bb4 Bg5 h6 Bh4 c5 d5'],
  ["Queen's Indian Defence", 'd4 Nf6 c4 e6 Nf3 b6 g3 Ba6 b3 Bb4+ Bd2 Be7 Bg2 c6 Bc3 d5'],
  ["Queen's Indian, Petrosian", 'd4 Nf6 c4 e6 Nf3 b6 a3 Bb7 Nc3 d5 cxd5 Nxd5'],
  ['Bogo-Indian Defence', 'd4 Nf6 c4 e6 Nf3 Bb4+ Bd2 Qe7 g3 Nc6 Bg2 Bxd2+ Nbxd2 d6'],
  ['Catalan Opening', 'd4 Nf6 c4 e6 g3 d5 Bg2 Be7 Nf3 O-O O-O dxc4 Qc2 a6 Qxc4 b5 Qc2 Bb7'],
  ['Catalan, Open', 'd4 Nf6 c4 e6 g3 d5 Bg2 dxc4 Nf3 c5 O-O Nc6 Qa4'],
  ['Catalan, Closed', 'd4 Nf6 c4 e6 g3 d5 Bg2 Be7 Nf3 O-O O-O c6 Qc2 Nbd7 Nbd2 b6'],
  ["King's Indian Defence", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6'],
  ["King's Indian, Classical", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5 O-O Nc6 d5 Ne7 Ne1 Nd7 Nd3 f5'],
  ["King's Indian, Petrosian", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5 d5 a5 Bg5 h6 Bh4'],
  ["King's Indian, Sämisch", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 f3 O-O Be3 e5 d5 Nh5 Qd2 Qh4+ g3 Nxg3'],
  ["King's Indian, Four Pawns Attack", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 f4 O-O Nf3 c5 d5 e6 Be2 exd5 cxd5'],
  ["King's Indian, Averbakh", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Be2 O-O Bg5 c5 d5 e6'],
  ["King's Indian, Fianchetto", 'd4 Nf6 c4 g6 Nf3 Bg7 g3 O-O Bg2 d6 O-O Nbd7 Nc3 e5 e4 c6 h3'],
  ["King's Indian, Makogonov", 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 h3 O-O Be3 e5 d5'],
  ['Grünfeld Defence', 'd4 Nf6 c4 g6 Nc3 d5'],
  ['Grünfeld, Exchange', 'd4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 Nxc3 bxc3 Bg7 Nf3 c5 Be3 Qa5 Qd2 O-O Rc1'],
  ['Grünfeld, Exchange, Bc4', 'd4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 Nxc3 bxc3 Bg7 Bc4 c5 Ne2 Nc6 Be3 O-O O-O'],
  ['Grünfeld, Russian', 'd4 Nf6 c4 g6 Nc3 d5 Nf3 Bg7 Qb3 dxc4 Qxc4 O-O e4 Bg4 Be3 Nfd7'],
  ['Grünfeld, 4.Bf4', 'd4 Nf6 c4 g6 Nc3 d5 Bf4 Bg7 e3 c5 dxc5 Qa5'],
  ['Benoni Defence, Modern', 'd4 Nf6 c4 c5 d5 e6 Nc3 exd5 cxd5 d6 e4 g6 Nf3 Bg7 Be2 O-O O-O Re8'],
  ['Benoni, Taimanov', 'd4 Nf6 c4 c5 d5 e6 Nc3 exd5 cxd5 d6 e4 g6 f4 Bg7 Bb5+'],
  ['Benko Gambit', 'd4 Nf6 c4 c5 d5 b5 cxb5 a6 bxa6 Bxa6 Nc3 d6 e4 Bxf1 Kxf1 g6'],
  ['Budapest Gambit', 'd4 Nf6 c4 e5 dxe5 Ng4 Bf4 Nc6 Nf3 Bb4+'],
  ['Old Indian Defence', 'd4 Nf6 c4 d6 Nc3 e5 Nf3 Nbd7 e4 Be7'],
  ['Dutch Defence', 'd4 f5'],
  ['Dutch, Leningrad', 'd4 f5 g3 Nf6 Bg2 g6 Nf3 Bg7 O-O O-O c4 d6 Nc3 Qe8'],
  ['Dutch, Stonewall', 'd4 f5 c4 Nf6 g3 e6 Bg2 d5 Nf3 c6 O-O Bd6'],
  ['Dutch, Classical', 'd4 f5 c4 Nf6 g3 e6 Bg2 Be7 Nf3 O-O O-O d6'],
  ['Dutch, Staunton Gambit', 'd4 f5 e4 fxe4 Nc3 Nf6 Bg5'],
  ['Englund Gambit', 'd4 e5 dxe5 Nc6 Nf3 Qe7'],
  ['Englund Gambit, Trap', 'd4 e5 dxe5 Nc6 Nf3 Qe7 Bf4 Qb4+ Bd2 Qxb2 Bc3 Bb4 Qd2 Bxc3 Qxc3 Qc1#'],
  // Flank openings
  ['English Opening', 'c4'],
  ['English, Symmetrical', 'c4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7 Nf3 Nf6 O-O O-O'],
  ['English, Reversed Sicilian', 'c4 e5 Nc3 Nf6 Nf3 Nc6 g3 d5 cxd5 Nxd5 Bg2 Nb6 O-O Be7'],
  ['English, Four Knights', 'c4 e5 Nc3 Nf6 Nf3 Nc6 e3 Bb4 Qc2'],
  ['English, Botvinnik', 'c4 e5 Nc3 Nc6 g3 g6 Bg2 Bg7 e4 d6 Nge2'],
  ['English, Anglo-Indian', 'c4 Nf6 Nc3 e6 e4 d5 e5'],
  ['English, Mikenas', 'c4 Nf6 Nc3 e6 e4 c5 e5 Ng8'],
  ['English, Hedgehog', 'c4 c5 Nf3 Nf6 Nc3 e6 g3 b6 Bg2 Bb7 O-O Be7 d4 cxd4 Qxd4 d6'],
  ['Réti Opening', 'Nf3 d5 c4 e6 g3 Nf6 Bg2 Be7 O-O O-O b3'],
  ['Réti, King\'s Indian Attack', 'Nf3 d5 g3 Nf6 Bg2 c6 O-O Bg4 d3 Nbd7'],
  ["King's Indian Attack", 'e4 e6 d3 d5 Nd2 Nf6 Ngf3 c5 g3 Nc6 Bg2 Be7 O-O O-O'],
  ['Zukertort Opening', 'Nf3 Nf6 c4 b6 g3 Bb7 Bg2 e6 O-O Be7'],
  ["Bird's Opening", 'f4 d5 Nf3 Nf6 e3 g6 b3 Bg7 Bb2 O-O'],
  ["Bird's Opening, From's Gambit", 'f4 e5 fxe5 d6 exd6 Bxd6'],
  ['Larsen Opening', 'b3 e5 Bb2 Nc6 e3 d5 Bb5'],
  ['Polish Opening', 'b4 e5 Bb2 Bxb4 Bxe5 Nf6'],
  ['Grob Opening', 'g4 d5 Bg2 Bxg4 c4 c6'],
  ['Van Geet Opening', 'Nc3 d5 e4 d4 Nce2 e5'],
  ['Hungarian Opening', 'g3 d5 Bg2 Nf6 Nf3 c6 O-O'],
  ['Sokolsky Opening', 'b4'],
];

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const BOOK_START = START;

/**
 * SAN line to UCI, or throws naming the first move that is not legal. Castling is written king to destination (e1g1), as games
 * and engines write it in standard chess; chessops writes it king to rook (e1h1).
 */
export function sanLine(san: string, fen = START): string[] {
  const pos = Chess.fromSetup(parseFen(fen).unwrap()).unwrap();
  const out: string[] = [];
  for (const s of san.split(/\s+/).filter(Boolean)) {
    const m = parseSan(pos, s);
    if (!m) throw new Error(`illegal or ambiguous ${s} after ${out.join(' ') || 'the start'} (${makeFen(pos.toSetup())})`);
    const castles = 'from' in m && pos.board.get(m.from)?.role === 'king' && pos.board.get(m.to)?.role === 'rook' && pos.board.get(m.to)?.color === pos.turn;
    out.push(castles ? makeUci({ from: m.from, to: m.to > m.from ? m.from + 2 : m.from - 2 }) : makeUci(m));
    pos.play(m);
  }
  return out;
}

interface Book { prefixes: Map<string, Set<string>>; named: Map<string, string> } // UCI prefix -> opening families through it; exact line -> name
let book: Book | null = null;
function load(): Book {
  if (book) return book;
  const prefixes = new Map<string, Set<string>>(), named = new Map<string, string>();
  for (const [name, san] of BOOK_LINES) {
    const uci = sanLine(san);
    if (!named.has(uci.join(' '))) named.set(uci.join(' '), name);
    const family = name.split(',')[0]!;
    for (let i = 1; i <= uci.length; i++) { const k = uci.slice(0, i).join(' '); prefixes.set(k, (prefixes.get(k) ?? new Set()).add(family)); }
  }
  return (book = { prefixes, named });
}

/** How many leading moves of a game from the standard start are book, and the name of the longest named line it follows. */
export function bookDepth(moves: string[], startFen?: string | null): { plies: number; name: string | null } {
  if (startFen && startFen.split(' ').slice(0, 4).join(' ') !== START.split(' ').slice(0, 4).join(' ')) return { plies: 0, name: null };
  const b = load();
  let plies = 0;
  let name = null as string | null;
  for (let i = 1; i <= moves.length; i++) {
    const k = moves.slice(0, i).join(' ');
    const families = b.prefixes.get(k);
    if (!families) break;
    plies = i;
    // The exact line's name; else, when every book line through here is one opening, that opening's name.
    const only = families.size === 1 ? [...families][0]! : null;
    name = b.named.get(k) ?? (only && !(name ?? '').startsWith(only) ? only : name);
  }
  return { plies, name };
}

/** Names the opening by the longest named line the game follows. */
export function openingName(moves: string[], startFen?: string | null): string | null {
  return bookDepth(moves, startFen).name;
}
