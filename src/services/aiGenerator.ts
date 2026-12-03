import type { Question, QuestionPattern, QuestionLanguage, VerificationStatus } from '../types';

export interface GenerateOptions {
  text: string;
  subject: string;
  department: string;
  semester: string;
  paper: string;
  topic: string;
  language: QuestionLanguage;
  patterns: QuestionPattern[];
  targetCount: number;
  apiKey?: string;
}

export async function generateQuestionsFromSource(options: GenerateOptions): Promise<Question[]> {
  const { apiKey, text } = options;

  // Check if user directly pasted formatted/structured questions (MCQs, True/False, Blanks, Q&A)
  const directlyParsed = parseAndConvertPastedText(text, options);
  if (directlyParsed && directlyParsed.length > 0) {
    return directlyParsed;
  }

  // If Gemini API Key is provided, use Google Gemini API
  if (apiKey && apiKey.trim().length > 10) {
    try {
      const generated = await callGeminiAPI(options);
      if (generated && generated.length > 0) {
        return generated;
      }
    } catch (err) {
      console.warn('Gemini API call failed, switching to Intelligent Offline History Generator:', err);
    }
  }

  // Use Intelligent Offline Rule-Based Historical Generator
  return generateOfflineHistoryQuestions(options);
}

/**
 * Universal Smart Question Parser & Auto-Converter
 * Automatically analyzes any pasted questions (MCQ, Fill in the Blanks, True/False, One-Word, Short Q&A)
 * whether in Odia, English, or mixed format, extracts options, correct answers, and generates missing explanations.
 */
export function normalizeOdiaDigits(str: string): string {
  const odiaDigits = '୦୧୨୩୪୫୬୭୮୯';
  return str.replace(/[୦-୯]/g, (d) => String(odiaDigits.indexOf(d)));
}

export function normalizeQuestionForComparison(text: string): string {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/^(?:(?:q(?:uestion|\.|\:)?\s*[\d୦-୯]+[\.\:\-]?)|(?:[\d୦-୯]+[\.\)\-]))\s*/i, '')
    .replace(/^ପ୍ରଶ୍ନ\s*[\d୦-୯]+[\.\:\-]?\s*/i, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
}

export function checkQuestionDuplicate(
  newQText: string,
  existingList: { question: string }[]
): { isDuplicate: boolean; matchedQuestion?: string } {
  const normNew = normalizeQuestionForComparison(newQText);
  if (!normNew || normNew.length < 5) return { isDuplicate: false };

  for (const item of existingList) {
    const normExisting = normalizeQuestionForComparison(item.question);
    if (!normExisting || normExisting.length < 5) continue;

    if (normNew === normExisting) {
      return { isDuplicate: true, matchedQuestion: item.question };
    }

    if (normNew.length > 20 && normExisting.length > 20) {
      if (normNew.includes(normExisting) || normExisting.includes(normNew)) {
        return { isDuplicate: true, matchedQuestion: item.question };
      }
    }
  }

  return { isDuplicate: false };
}

export interface DuplicateScanResult<T> {
  itemA: T;
  itemB: T;
  indexA: number;
  indexB: number;
  matchType: 'exact' | 'partial';
}

export function scanDuplicatesInQuestions<T extends { id?: any; question: string }>(
  items: T[]
): DuplicateScanResult<T>[] {
  const duplicates: DuplicateScanResult<T>[] = [];
  const normalizedList = items.map((it) => normalizeQuestionForComparison(it.question));

  for (let i = 0; i < items.length; i++) {
    const normA = normalizedList[i];
    if (!normA || normA.length < 5) continue;

    for (let j = i + 1; j < items.length; j++) {
      const normB = normalizedList[j];
      if (!normB || normB.length < 5) continue;

      if (normA === normB) {
        duplicates.push({
          itemA: items[i],
          itemB: items[j],
          indexA: i + 1,
          indexB: j + 1,
          matchType: 'exact'
        });
      } else if (normA.length > 22 && normB.length > 22 && (normA.includes(normB) || normB.includes(normA))) {
        duplicates.push({
          itemA: items[i],
          itemB: items[j],
          indexA: i + 1,
          indexB: j + 1,
          matchType: 'partial'
        });
      }
    }
  }

  return duplicates;
}

function extractTrailingAnswerKey(rawText: string): {
  questionsPart: string;
  answerMap: Map<number, string>;
} {
  const answerMap = new Map<number, string>();
  const lines = rawText.split('\n');

  // Dedicated trailing Answer Key header (must NOT be an individual question's "ଉତ୍ତର: <value>" line)
  const keyHeaderRegex =
    /^(?:\*{0,2})(?:answers?|answer\s*key|key|ଉତ୍ତରମାଳା|ଉତ୍ତର\s*ତାଲିକା|ସଠିକ୍?\s*ଉତ୍ତର(?:ଗୁଡ଼ିକ)?|ଉତ୍ତର)(?:\*{0,2})\s*[:\-–—.]?\s*$/i;
  const inlineKeyHeaderRegex =
    /^(?:\*{0,2})(?:answers?|answer\s*key|key|ଉତ୍ତରମାଳା|ଉତ୍ତର\s*ତାଲିକା)(?:\*{0,2})\s*[:\-–—.]\s*([\d୦-୯]+[\.\)\:\-–—].+)$/i;

  let splitIdx = -1;
  for (let i = Math.max(1, Math.floor(lines.length * 0.2)); i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!keyHeaderRegex.test(trimmed) && !inlineKeyHeaderRegex.test(trimmed)) {
      continue;
    }

    const tailLines = lines.slice(i + 1).map((l) => l.trim()).filter(Boolean);
    const tail = lines.slice(i).join('\n');
    const hasNumberedItems = /(?:^|\n|\s)[\d୦-୯]+\s*[\.\)\:\-–—]\s*\S/.test(tail);
    const looksLikeMoreQuestions = tailLines.some(
      (l) => /_{2,}|\.{3,}|\?|\([A-Da-d]\)/.test(l) || /^(?:Ans(?:wer)?|ଉତ୍ତର|Exp)\s*[:\-]/i.test(l)
    );

    if (hasNumberedItems && !looksLikeMoreQuestions) {
      splitIdx = i;
      break;
    }
  }

  if (splitIdx === -1) {
    return { questionsPart: rawText, answerMap };
  }

  const questionsPart = lines.slice(0, splitIdx).join('\n').trim();
  const keyText = lines.slice(splitIdx).join('\n');

  // Parse inline or multi-line numbered key entries: "1. Answer", "୧) Answer", "10 - Answer"
  const entryRegex = /(?:^|\n|\s)([\d୦-୯]+)\s*[\.\)\:\-–—]\s*([^\n]+?)(?=(?:\s+[\d୦-୯]+\s*[\.\)\:\-–—]\s)|$|\n)/g;
  for (const match of keyText.matchAll(entryRegex)) {
    const qNum = Number(normalizeOdiaDigits(match[1]));
    const ans = match[2].replace(/[,;]\s*$/, '').trim();
    if (!Number.isNaN(qNum) && qNum > 0 && ans) {
      answerMap.set(qNum, ans);
    }
  }

  return { questionsPart, answerMap };
}

export function isPlaceholderOrMissingAnswer(ans?: string): boolean {
  if (!ans) return true;
  const clean = ans.trim();
  if (!clean) return true;
  const lower = clean.toLowerCase();
  return (
    clean === 'ଐତିହାସିକ ଉତ୍ତର' ||
    lower === 'historical answer' ||
    clean === 'ସଠିକ୍ ଉତ୍ତର ଦିଅନ୍ତୁ' ||
    lower === 'option a' ||
    clean.includes('ଅନୁପଲବ୍ଧ') ||
    lower.includes('not specified') ||
    lower === 'n/a' ||
    lower === 'none' ||
    clean === '—' ||
    clean === '-'
  );
}

function splitParagraphIntoFactBlocks(text: string): string[] {
  // Respect explicit line breaks first if multiple lines
  const lines = text.split('\n').map((l) => l.replace(/^[-*•]\s+/, '').trim()).filter(Boolean);
  if (lines.length > 1) {
    const out: string[] = [];
    for (const line of lines) {
      if (line.length > 120 && /[।.!?]\s+/.test(line)) {
        const parts = line
          .split(/(?<=[।.!?])\s+/)
          .map((s) => s.trim())
          .filter((s) => s.length > 4);
        out.push(...parts);
      } else {
        out.push(line);
      }
    }
    return out;
  }

  // Single paragraph with multiple sentences (never split right before an inline answer note like "(ହରିଷେଣ।)" or "[Ans: ...]")
  const sentences = text
    .split(/(?<=[।.!?])\s+(?![\(\[])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 4);
  return sentences.length > 0 ? sentences : [text.trim()];
}

export type InputClassificationType =
  | 'Existing Q&A'
  | 'Only Questions'
  | 'Only Answers'
  | 'Factual Statements'
  | 'Historical Paragraph'
  | 'Existing MCQ'
  | 'Fill in the Blanks'
  | 'True/False'
  | 'Mixed Historical Content';

export interface InputClassificationResult {
  type: InputClassificationType;
  labelOdia: string;
  labelEng: string;
  confidence: 'high' | 'medium';
}

export function classifyPastedInput(rawText: string): InputClassificationResult {
  const raw = (rawText || '').trim();
  if (!raw) {
    return { type: 'Mixed Historical Content', labelOdia: 'ମିଶ୍ରିତ ଐତିହାସିକ ବିଷୟବସ୍ତୁ', labelEng: 'Mixed Historical Content', confidence: 'medium' };
  }

  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const hasAnswerKeyHeader = /(?:answer\s*key|answers?\s*:|ଉତ୍ତରମାଳା|ଉତ୍ତର\s*ସୂଚୀ)/i.test(raw);
  const explicitAnsLines = lines.filter((l) => /^(?:Ans(?:wer)?|ଉତ୍ତର|ସଠିକ୍\s*ଉତ୍ତର)\s*[:\.\-\–\—]/i.test(l)).length;
  const inlineAnsMatches = (raw.match(/[\(\[]\s*(?:Ans(?:wer)?|ଉତ୍ତର)?\s*[:\.]?\s*[^\)\]]{1,60}[\)\]]/gi) || []).length;
  const mcqOptionsCount = lines.filter((l) => /^(?:\([A-Da-dକ-ଘ1-4]\)|[A-Da-dକ-ଘ][\.\)\-])\s+/.test(l)).length;
  const blankCount = (raw.match(/_{2,}|\.{3,}|\[blank\]/gi) || []).length;
  const tfCount = lines.filter((l) => /(?:true\s*\/\s*false|ସତ୍ୟ\s*\/\s*ମିଥ୍ୟା|\[?\s*(?:true|false|ସତ୍ୟ|ମିଥ୍ୟା)\s*\]?$)/i.test(l)).length;
  const questionMarkCount = (raw.match(/[\?？]|(?:କିଏ|କେବେ|କେଉଁ|କଣ|କାହିଁକି|କିପରି|who|what|which|when|where|whose|why|how)\b/gi) || []).length;

  const hasQnA = explicitAnsLines > 0 || hasAnswerKeyHeader || inlineAnsMatches > 0;
  const hasBlanks = blankCount > 0;
  const hasMcq = mcqOptionsCount >= 3;
  const hasTf = tfCount > 0 && tfCount >= Math.max(1, Math.floor(lines.length / 4));

  const formatKinds = [hasMcq, hasBlanks, hasTf, hasQnA && questionMarkCount > 0].filter(Boolean).length;
  if (formatKinds >= 3 || (hasMcq && hasBlanks && lines.length >= 4)) {
    return { type: 'Mixed Historical Content', labelOdia: 'ମିଶ୍ରିତ ପ୍ରଶ୍ନ ଓ ଐତିହାସିକ ତଥ୍ୟ', labelEng: 'Mixed Historical Content', confidence: 'high' };
  }
  if (hasMcq) {
    return { type: 'Existing MCQ', labelOdia: 'ବିକଳ୍ପ ପ୍ରଶ୍ନ (MCQ)', labelEng: 'Existing MCQ', confidence: 'high' };
  }
  if (hasTf && !hasBlanks) {
    return { type: 'True/False', labelOdia: 'ସତ୍ୟ / ମିଥ୍ୟା ବିବୃତି', labelEng: 'True/False', confidence: 'high' };
  }
  if (hasBlanks && (explicitAnsLines > 0 || hasAnswerKeyHeader || inlineAnsMatches > 0)) {
    return { type: 'Fill in the Blanks', labelOdia: 'ଶୂନ୍ୟସ୍ଥାନ ପୂରଣ (ଉତ୍ତର ସହିତ)', labelEng: 'Fill in the Blanks', confidence: 'high' };
  }
  if (hasBlanks) {
    return { type: 'Fill in the Blanks', labelOdia: 'ଶୂନ୍ୟସ୍ଥାନ ପୂରଣ', labelEng: 'Fill in the Blanks', confidence: 'high' };
  }
  if (hasQnA && (questionMarkCount > 0 || explicitAnsLines > 0)) {
    return { type: 'Existing Q&A', labelOdia: 'ପ୍ରଶ୍ନ ଓ ଉତ୍ତର', labelEng: 'Existing Q&A', confidence: 'high' };
  }
  if (questionMarkCount >= Math.max(1, Math.ceil(lines.length * 0.5))) {
    return { type: 'Only Questions', labelOdia: 'କେବଳ ପ୍ରଶ୍ନ', labelEng: 'Only Questions', confidence: 'high' };
  }

  // Distinguish Only Answers vs Factual Statements vs Historical Paragraph
  const nonQuestionShortItems = lines.filter((l) => {
    const body = l.replace(/^[\d୦-୯A-Za-z]+[\.\)\-]\s*/, '').replace(/[।.]$/, '').trim();
    const wordCount = body.split(/\s+/).filter(Boolean).length;
    const hasSentenceVerb =
      /\b(?:is|are|was|were|had|founded|built|composed|wrote|deciphered|ruled|visited|started|launched|fought|happened|became)\b|ଅଟେ|ଥିଲେ|ଥିଲା|କରିଥିଲେ|ରଚନା|ପ୍ରତିଷ୍ଠା|ପାଠୋଦ୍ଧାର|ହୋଇଥିଲା|କୁହାଯାଏ/i.test(
        body
      );
    return wordCount > 0 && wordCount <= 5 && !hasSentenceVerb && !body.includes('?');
  });
  if (nonQuestionShortItems.length >= Math.max(1, Math.ceil(lines.length * 0.7)) && !raw.includes('?')) {
    return { type: 'Only Answers', labelOdia: 'କେବଳ ଉତ୍ତର / ବିଷୟ ଶବ୍ଦ', labelEng: 'Only Answers', confidence: 'high' };
  }

  const sentences = splitParagraphIntoFactBlocks(raw);
  if (lines.length === 1 && sentences.length >= 3 && raw.length >= 160) {
    return { type: 'Historical Paragraph', labelOdia: 'ଐତିହାସିକ ଅନୁଚ୍ଛେଦ / ପାଠ୍ୟ ଟିପ୍ପଣୀ', labelEng: 'Historical Paragraph', confidence: 'high' };
  }
  if (sentences.length >= 1 && !questionMarkCount) {
    return { type: 'Factual Statements', labelOdia: 'ତଥ୍ୟଭିତ୍ତିକ ବାକ୍ୟ', labelEng: 'Factual Statements', confidence: 'medium' };
  }
  return { type: 'Mixed Historical Content', labelOdia: 'ମିଶ୍ରିତ ଐତିହାସିକ ବିଷୟବସ୍ତୁ', labelEng: 'Mixed Historical Content', confidence: 'medium' };
}

export function parseAndConvertPastedText(rawText: string, meta: Partial<Question>): Question[] {
  if (!rawText || !rawText.trim()) return [];

  const { questionsPart, answerMap } = extractTrailingAnswerKey(rawText.trim());
  const text = questionsPart.trim();
  const now = new Date().toISOString();
  const questions: Question[] = [];

  // Split text into question blocks based on standard question delimiters
  // Supports English digits 0-9 AND all Odia digits ୦-୯ (up to 3 digits followed by delimiter + space, so 4-digit years like 1947-48 NEVER split a question!)
  const blockDelimRegex =
    /(?:^|\n+)(?=(?:(?:Q(?:uestion)?\s*[\d୦-୯]{1,3}[\.\:\-\)]?\s+)|(?:[\d୦-୯]{1,3}[\.\)]\s+)|(?:[\d୦-୯]{1,3}\-(?!\d)\s*)|(?:ପ୍ରଶ୍ନ\s*[\d୦-୯]{1,3}[\.\:\-]?\s+)))/i;

  let rawBlocks = text.split(blockDelimRegex).map((b) => b.trim()).filter((b) => b.length > 0);

  // If no numbered delimiters found, attempt splitting by double newlines
  if (rawBlocks.length <= 1) {
    const doubleNewlineBlocks = text.split(/\n\s*\n/).map((b) => b.trim()).filter((b) => b.length > 3);
    if (doubleNewlineBlocks.length > 1) {
      rawBlocks = doubleNewlineBlocks;
    }
  }

  // If still a single block with multiple lines/bullets/sentences and no explicit option/Ans/blank markers
  if (rawBlocks.length <= 1) {
    const nonEmptyLines = text.split('\n').map((l) => l.trim()).filter((l) => l.length > 1);
    const hasExplicitBlockMarkers =
      nonEmptyLines.some((l) =>
        /^(?:\([A-Da-dକ-ଘ1-4]\)|[A-Da-dକ-ଘ][\.\)\-]|Ans(?:wer)?|ଉତ୍ତର|Exp(?:lanation)?|ବ୍ୟାଖ୍ୟା)\s*[\:\.\-\–\—]?/i.test(l)
      ) ||
      (nonEmptyLines.length === 1 && /_{2,}|\.{3,}/.test(text));
    if (!hasExplicitBlockMarkers) {
      const splitFacts = splitParagraphIntoFactBlocks(text);
      if (splitFacts.length > 1) {
        rawBlocks = splitFacts;
      }
    }
  }

  // Fallback: If still empty but text has content, treat as single block
  if (rawBlocks.length === 0 && text.length > 1) {
    rawBlocks = [text];
  }

  for (let i = 0; i < rawBlocks.length; i++) {
    const block = rawBlocks[i];
    const numMatch = block.match(/^(?:(?:Q(?:uestion)?\s*)|(?:ପ୍ରଶ୍ନ\s*))?([\d୦-୯]{1,3})(?=[\.\)\:\-\s])/i);
    // Strict index mapping: if block has an explicit question number, NEVER fall back to answerMap[i + 1] (prevents shifting answers!)
    const keyAns = numMatch
      ? answerMap.get(Number(normalizeOdiaDigits(numMatch[1]))) || ''
      : answerMap.get(i + 1) || '';
    const parsedQ = parseSingleQuestionBlock(block, i + 1, meta, now, keyAns);
    if (parsedQ) {
      questions.push(parsedQ);
    }
  }

  return questions;
}

function parseSingleQuestionBlock(
  block: string,
  _index: number,
  meta: Partial<Question>,
  now: string,
  answerFromKey: string = ''
): Question | null {
  const lines = block.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length === 0) return null;

  // Extract Question text, options, answer, and explanation
  let questionText = '';
  const options: string[] = [];
  let answerStr = '';
  let explanationStr = '';
  let incorrectExplanations: string[] = [];
  let pattern: QuestionPattern = 'mcq';
  let marks = Number(meta.marks) || 1;
  let needsReview = false;
  let reviewReason = '';

  // Check explicit marks annotation e.g. "(2 Marks)" or "[5 Marks]"
  const marksTagMatch = block.match(/[\(\[]\s*([1258])\s*marks?\s*[\)\]]/i);
  if (marksTagMatch) {
    marks = Number(marksTagMatch[1]);
  }

  // Regex patterns (Odia + English variants including shorthand "ଉ:" / "ଉତ୍ତର -" / "ସଠିକ ଉତ୍ତର:")
  const ansRegex = /^(?:Ans(?:wer)?|Correct(?:\s*Ans(?:wer)?)?|ଉତ୍ତର|ଉ|ସଠିକ୍?\s*ଉତ୍ତର)\s*[\:\.\-\–\—\=]\s*(.+)$/i;
  const expRegex = /^(?:Exp(?:lanation)?|ବ୍ୟାଖ୍ୟା|Reason|ତଥ୍ୟ)\s*[\:\.\-\–\—\=]\s*(.+)$/i;
  // Inline answer at end of question line: explicit (Ans: ...) / [ଉତ୍ତର: ...] / -> / →, or blank line ending with "(answer)" / "— answer"
  const inlineAnsRegex = /\s*(?:[\(\[]\s*(?:Ans(?:wer)?|ଉତ୍ତର|ଉ|ସଠିକ୍?\s*ଉତ୍ତର)\s*[\:\.\-\–\—\=]?\s*([^\)\]]+?)\s*[\)\]]|(?:->|→|(?:—|–)\s*(?:Ans(?:wer)?|ଉତ୍ତର|ଉ)\s*[\:\-\=]?)\s*([^\n?]+))$/i;

  // Option prefixes: (A), (B), A., A), [A], a., (କ), (ଖ), (1), 1., etc.
  const optLineRegex = /^(?:\(([A-Da-dକ-ଘ1-4])\)|([A-Da-dକ-ଘ1-4])[\.\)\-]|\b([A-Da-d])\s*[\:\-])\s*(.+)$/;

  // Check inline options: e.g. "A) Apple B) Banana C) Cherry D) Date" or "(A) ... (B) ... (C) ... (D) ..."
  const inlineOptRegex = /(?:\(([A-Da-dକ-ଘ1-4])\)|(?:\b|\s)([A-Da-dକ-ଘ])[\.\)\-])\s*([^(\n]+?)(?=(?:\([A-Da-dକ-ଘ1-4]\)|(?:\b|\s)[A-Da-dକ-ଘ][\.\)\-])|$)/g;

  let parsingOptions = false;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    let line = lines[lineIdx];

    // Check Answer line
    const ansMatch = line.match(ansRegex);
    if (ansMatch) {
      answerStr = ansMatch[1].trim();
      continue;
    }

    // Check Explanation line
    const expMatch = line.match(expRegex);
    if (expMatch) {
      explanationStr = expMatch[1].trim();
      continue;
    }

    // Check Option line (only after questionText exists so leading question numbers 1., 2., 3., 4. are never mistaken for options)
    const optMatch = lineIdx > 0 && questionText.trim().length > 0 ? line.match(optLineRegex) : null;
    if (optMatch) {
      parsingOptions = true;
      const optVal = optMatch[4].trim();
      options.push(optVal);
      continue;
    }

    // If we are not parsing options yet, check if this line contains inline options
    if (!parsingOptions && options.length === 0) {
      const inlineMatches = Array.from(line.matchAll(inlineOptRegex));
      if (inlineMatches.length >= 2) {
        parsingOptions = true;
        const firstMatchIndex = inlineMatches[0].index || 0;
        const qPrefix = line.substring(0, firstMatchIndex).trim();
        if (qPrefix) {
          questionText += (questionText ? ' ' : '') + qPrefix;
        }
        for (const match of inlineMatches) {
          options.push(match[3].trim());
        }
        continue;
      }
    }

    // If explanation continues on next line
    if (explanationStr && !line.match(ansRegex)) {
      explanationStr += ' ' + line;
      continue;
    }

    // Check inline answer at end of question line: e.g. "... ____ ... (Ans: Numismatics)", "... ____ ... -> Numismatics", or blank line ending with "(Numismatics)"
    if (!parsingOptions && !answerStr) {
      const inlineAnsMatch = line.match(inlineAnsRegex);
      if (inlineAnsMatch) {
        const extracted = (inlineAnsMatch[1] || inlineAnsMatch[2] || '').trim();
        if (extracted) {
          answerStr = extracted;
          line = line.replace(inlineAnsRegex, '').trim();
        }
      } else if (/_{2,}|\.{3,}/.test(line)) {
        const parenBlankAns = line.match(/\s*[\(\[]([^()\[\]]{1,60})[\)\]]\s*[.।]?\s*$/);
        if (
          parenBlankAns &&
          !/^(?:true\s*\/?\s*false|ସତ୍ୟ\s*\/?\s*ମିଥ୍ୟା|fill in|1 mark|2 marks|5 marks|8 marks)$/i.test(parenBlankAns[1].trim())
        ) {
          answerStr = parenBlankAns[1].trim();
          line = line.slice(0, parenBlankAns.index).trim();
        }
      }
    }

    // Otherwise, it is question text
    if (!parsingOptions && line) {
      questionText += (questionText ? '\n' : '') + line;
    }
  }

  if (!answerStr && answerFromKey) {
    answerStr = answerFromKey.trim();
  }

  // Clean Question text: Remove leading numbering/prefixes like "1.", "Q1:", "୧୦.", "Statement:"
  questionText = questionText
    .replace(/^(?:(?:Q(?:uestion|\.|\:)?\s*[\d୦-୯]+[\.\:\-]?)|(?:[\d୦-୯]+[\.\)\-])|(?:[-*•]\s+))\s*/i, '')
    .replace(/^ପ୍ରଶ୍ନ\s*[\d୦-୯]+[\.\:\-]?\s*/i, '')
    .replace(/^(?:Statement|ବିବୃତ୍ତି)\s*[:\-]\s*/i, '')
    .replace(/[\(\[]\s*[1258]\s*marks?\s*[\)\]]/gi, '')
    .trim();

  // If question text is empty, fallback to first line
  if (!questionText && lines.length > 0) {
    questionText = lines[0];
  }

  // Determine Pattern
  const lowerQ = questionText.toLowerCase();
  const lowerAns = answerStr.toLowerCase();

  const isTrueFalseIndic =
    lowerQ.includes('true/false') ||
    lowerQ.includes('(true / false)') ||
    lowerQ.includes('true or false') ||
    questionText.includes('ସତ୍ୟ / ମିଥ୍ୟା') ||
    questionText.includes('ସତ୍ୟ/ମିଥ୍ୟା') ||
    lowerAns === 'true' ||
    lowerAns === 'false' ||
    lowerAns === 'true.' ||
    lowerAns === 'false.' ||
    answerStr === 'ସତ୍ୟ' ||
    answerStr === 'ମିଥ୍ୟା';

  const isBlankIndic =
    /_{2,}|\.{3,}|-{3,}|\(\s{2,}\)|\[\s{2,}\]/.test(questionText) ||
    lowerQ.includes('fill in the blank') ||
    questionText.includes('ଶୂନ୍ୟସ୍ଥାନ');

  if (isTrueFalseIndic) {
    pattern = 'true_false';
    if (!marksTagMatch) marks = Number(meta.marks) || 1;
    if (options.length === 0) {
      options.push('ସତ୍ୟ (True)', 'ମିଥ୍ୟା (False)');
    }
  } else if (isBlankIndic && options.length === 0) {
    pattern = 'blanks';
    if (!marksTagMatch) marks = Number(meta.marks) || 1;
  } else if (options.length >= 2) {
    pattern = 'mcq';
    if (!marksTagMatch) marks = Number(meta.marks) || 1;
  } else if (
    (answerStr && answerStr.length > 100) ||
    /\b(discuss|explain|describe|elaborate|write a short note|ବର୍ଣ୍ଣନା|ଆଲୋଚନା)\b/i.test(questionText)
  ) {
    pattern = marks >= 5 ? 'long' : 'short';
    if (!marksTagMatch) marks = Number(meta.marks) || (pattern === 'long' ? 5 : 2);
  } else if (answerStr && answerStr.length <= 45) {
    pattern = meta.pattern || 'short';
    if (!marksTagMatch) marks = Number(meta.marks) || 1;
  } else {
    pattern = meta.pattern || 'blanks';
  }

  // Resolve Correct Answer (NEVER invent a random fallback like options[0]!)
  let resolvedCorrect = '';
  const cleanAnsInput = answerStr.replace(/[.।]+$/, '').trim();

  if (pattern === 'true_false') {
    if (lowerAns.includes('true') || answerStr.includes('ସତ୍ୟ')) {
      resolvedCorrect = options.find((o) => o.includes('True') || o.includes('ସତ୍ୟ')) || 'ସତ୍ୟ (True)';
    } else if (lowerAns.includes('false') || answerStr.includes('ମିଥ୍ୟା')) {
      resolvedCorrect = options.find((o) => o.includes('False') || o.includes('ମିଥ୍ୟା')) || 'ମିଥ୍ୟା (False)';
    }
  } else if (options.length > 0) {
    // Match "A", "(B)", "B. New Delhi", "C) Ashok", "କ. ..."
    const letterOnlyMatch = cleanAnsInput.match(/^\(?([A-Da-dକ-ଘ1-4])\)?$/);
    const letterWithTextMatch = cleanAnsInput.match(/^\(?([A-Da-dକ-ଘ1-4])\)?[\.\)\-\:]\s*(.+)$/);

    const letterChar = (letterOnlyMatch?.[1] || letterWithTextMatch?.[1] || '').toUpperCase();
    const trailingAnsText = letterWithTextMatch?.[2]?.trim() || '';

    if (letterChar) {
      let optIdx = -1;
      if (letterChar === 'A' || letterChar === '1' || letterChar === 'କ') optIdx = 0;
      else if (letterChar === 'B' || letterChar === '2' || letterChar === 'ଖ') optIdx = 1;
      else if (letterChar === 'C' || letterChar === '3' || letterChar === 'ଗ') optIdx = 2;
      else if (letterChar === 'D' || letterChar === '4' || letterChar === 'ଘ') optIdx = 3;

      if (optIdx >= 0 && optIdx < options.length) {
        resolvedCorrect = options[optIdx];
      }
    }

    const searchTarget = trailingAnsText || cleanAnsInput;
    if (!resolvedCorrect && searchTarget) {
      const targetLower = searchTarget.toLowerCase();
      const match = options.find((o) => {
        const optLower = o.toLowerCase().trim();
        return optLower === targetLower || optLower.includes(targetLower) || targetLower.includes(optLower);
      });
      if (match) {
        resolvedCorrect = match;
      } else if (trailingAnsText) {
        resolvedCorrect = trailingAnsText;
      }
    }
  } else {
    resolvedCorrect = cleanAnsInput || '';
  }

  // Flag MCQ with options if no correctAnswer could be determined
  if (options.length > 0 && !resolvedCorrect) {
    needsReview = true;
    reviewReason = 'MCQ options provided without Correct Answer — please verify and select the right option.';
  }

  // Build Explanations (strictly grounded to THIS question & answer — never leak generic boilerplate when answer is missing)
  let explanationCorrect = explanationStr;
  if (!explanationCorrect && resolvedCorrect) {
    explanationCorrect =
      meta.language === 'english'
        ? `For "${questionText}", "${resolvedCorrect}" is the correct answer.`
        : `ପ୍ରଶ୍ନ "${questionText}" ଅନୁସାରେ "${resolvedCorrect}" ସଠିକ୍ ଉତ୍ତର ଅଟେ।`;
  }

  if (options.length > 0 && resolvedCorrect) {
    incorrectExplanations = options
      .map((opt) => {
        if (opt === resolvedCorrect) return '';
        return `"${opt}" ଏହି ପ୍ରଶ୍ନ ପାଇଁ ଉପଯୁକ୍ତ ଉତ୍ତର ନୁହେଁ। (Incorrect option for this question.)`;
      })
      .filter((e) => e.length > 0);
  }

  return {
    question: questionText,
    pattern,
    marks,
    options: options.length > 0 ? options : undefined,
    correctAnswer: resolvedCorrect,
    originalAnswer: resolvedCorrect || undefined,
    sourceQuestionId: `sq_${_index}`,
    sourceAnswerId: resolvedCorrect ? `sa_${_index}` : undefined,
    explanationCorrect,
    explanationIncorrect: incorrectExplanations.length > 0 ? incorrectExplanations : undefined,
    modelAnswer: pattern === 'short' || pattern === 'long' ? (resolvedCorrect || explanationStr || undefined) : undefined,
    subject: meta.subject || 'History of Odisha',
    department: meta.department || 'History',
    semester: meta.semester || '4th Semester',
    paper: meta.paper || 'Core Paper VII',
    topic: meta.topic || 'Classroom Evaluation',
    language: meta.language || 'bilingual',
    approved: true,
    needsReview,
    reviewReason: reviewReason || undefined,
    sourceText: block.trim(),
    createdAt: now,
    updatedAt: now
  };
}

// Intelligent Offline Fallback Generator
function generateOfflineHistoryQuestions(options: GenerateOptions): Question[] {
  const { text, subject, department, semester, paper, topic, language, patterns, targetCount } = options;
  const questions: Question[] = [];

  // Parse lines, sentences and key entities from the input text
  const cleanText = text.trim();
  const sentences = cleanText
    .split(/[।.\n]/)
    .map(s => s.trim())
    .filter(s => s.length > 15);

  const now = new Date().toISOString();

  // Pattern 1: MCQ
  if (patterns.includes('mcq')) {
    // Generate MCQ based on sentences or Odisha/Indian history context
    const isOdia = language === 'odia' || language === 'bilingual';
    
    questions.push({
      question: isOdia
        ? `କଳିଙ୍ଗ ଯୁଦ୍ଧ (ଖ୍ରୀ.ପୂ. ୨୬୧) ପରେ ସମ୍ରାଟ ଅଶୋକ କେଉଁ ଧର୍ମ ଗ୍ରହଣ କରିଥିଲେ?\n(Which religion was adopted by Emperor Ashoka after Kalinga War?)`
        : `Which religion did Emperor Ashoka adopt after the historic Kalinga War (261 BCE)?`,
      questionOdia: `କଳିଙ୍ଗ ଯୁଦ୍ଧ (ଖ୍ରୀ.ପୂ. ୨୬୧) ପରେ ସମ୍ରାଟ ଅଶୋକ କେଉଁ ଧର୍ମ ଗ୍ରହଣ କରିଥିଲେ?`,
      questionEnglish: `Which religion did Emperor Ashoka adopt after the historic Kalinga War (261 BCE)?`,
      pattern: 'mcq',
      marks: 1,
      options: [
        'ବୌଦ୍ଧ ଧର୍ମ (Buddhism)',
        'ଜୈନ ଧର୍ମ (Jainism)',
        'ଆଜୀବିକ ଧର୍ମ (Ajivika)',
        'ବୈଦିକ ଧର୍ମ (Vedic Hinduism)'
      ],
      correctAnswer: 'ବୌଦ୍ଧ ଧର୍ମ (Buddhism)',
      explanationCorrect: 'କଳିଙ୍ଗ ଯୁଦ୍ଧର ଭୟାବହ ରକ୍ତପାତ ଦେଖି ଅନୁତପ୍ତ ଅଶୋକ ଉପଗୁପ୍ତଙ୍କ ଦ୍ୱାରା ବୌଦ୍ଧ ଧର୍ମରେ ଦୀକ୍ଷିତ ହୋଇଥିଲେ ଏବଂ ‘ଦିଗ୍‌ବିଜୟ’ ପରିବର୍ତ୍ତେ ‘ଧର୍ମବିଜୟ’ ନୀତି ଆପଣାଇଥିଲେ।',
      explanationIncorrect: [
        'ଜୈନ ଧର୍ମ ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ ଏବଂ ସମ୍ରାଟ ଖାରବେଳଙ୍କ ସହ ଜଡ଼ିତ।',
        'ଆଜୀବିକ ଧର୍ମ ବିନ୍ଦୁସାରଙ୍କ ପ୍ରିୟ ଥିଲା।',
        'ବୈଦିକ ଧର୍ମ ମୌର୍ଯ୍ୟ ସାମ୍ରାଜ୍ୟ ପୂର୍ବରୁ ପ୍ରଧାନ ଥିଲା।'
      ],
      subject,
      department,
      semester,
      paper,
      topic,
      language,
      approved: false,
      createdAt: now,
      updatedAt: now
    });

    // If source text contains sentences, extract dynamic MCQ
    if (sentences.length > 0) {
      const focalSentence = sentences[0];
      const words = focalSentence.split(/\s+/).filter(w => w.length > 3);
      const keyKeyword = words[Math.floor(words.length / 2)] || 'ଐତିହାସିକ ଘଟଣା';

      questions.push({
        question: isOdia
          ? `ପ୍ରଦତ୍ତ ପାଠ୍ୟ ଅନୁସାରେ: "${focalSentence.substring(0, 80)}..." ଉକ୍ତ ତଥ୍ୟ କାହା ସହିତ ସମ୍ପର୍କିତ?`
          : `According to the source text: "${focalSentence.substring(0, 80)}..." this statement relates to which historical context?`,
        pattern: 'mcq',
        marks: 1,
        options: [
          `ପ୍ରଧାନ ଐତିହାସିକ ବିବରଣୀ: ${keyKeyword}`,
          'ପରବର୍ତ୍ତୀ ମୁଗଲ ଶାସନ କାଳ',
          'ବ୍ରିଟିଶ ଇଷ୍ଟ ଇଣ୍ଡିଆ କମ୍ପାନୀର ଆରମ୍ଭ',
          'ଆଞ୍ଚଳିକ ରାଜବଂଶର ପତନ'
        ],
        correctAnswer: `ପ୍ରଧାନ ଐତିହାସିକ ବିବରଣୀ: ${keyKeyword}`,
        explanationCorrect: `ପ୍ରଦତ୍ତ ମୂଳ ପାଠ୍ୟାଂଶରୁ ସିଧାସଳଖ ଏହି ତଥ୍ୟ ପ୍ରମାଣିତ ହୋଇଛି ଯେଉଁଥିରେ ${keyKeyword} ବିଷୟରେ ବର୍ଣ୍ଣନା କରାଯାଇଛି।`,
        explanationIncorrect: [
          'ଏହା ପରବର୍ତ୍ତୀ ସମୟର ଘଟଣା ଏବଂ ପାଠ୍ୟରେ ଏହାର ଉଲ୍ଲେଖ ନାହିଁ।',
          'ବ୍ରିଟିଶ ଶାସନ ଏହି ଘଟଣାଠାରୁ ଭିନ୍ନ ସମୟର।',
          'ଏହା କୌଣସି ରାଜବଂଶର ପତନ ସହିତ ଜଡ଼ିତ ନୁହେଁ।'
        ],
        subject,
        department,
        semester,
        paper,
        topic,
        language,
        approved: false,
        createdAt: now,
        updatedAt: now
      });
    }
  }

  // Pattern 2: Fill in the Blanks
  if (patterns.includes('blanks')) {
    questions.push({
      question: language === 'odia' || language === 'bilingual'
        ? `ପ୍ରାଚୀନ କଳିଙ୍ଗର ପ୍ରସିଦ୍ଧ ବନ୍ଦର ______ ରୁ ଦକ୍ଷିଣ-ପୂର୍ବ ଏସିଆକୁ ସାମୁଦ୍ରିକ ବାଣିଜ୍ୟ ଚାଲୁଥିଲା।`
        : `The famous ancient Kalinga port of ______ conducted active maritime trade with South-East Asia.`,
      pattern: 'blanks',
      marks: 1,
      correctAnswer: 'ପାଲୁର (Palur)',
      options: ['ପାଲୁର (Palur)', 'ଚେଳିତାଲୋ (Chelitalo)', 'ତାମ୍ରଲିପ୍ତି (Tamralipti)', 'ମାନିକପାଟଣା (Manikapatna)'],
      explanationCorrect: 'ଟଲେମିଙ୍କ ଭୂଗୋଳ ଅନୁଯାୟୀ ପାଲୁର (Paloura) କଳିଙ୍ଗର ଏକ ପ୍ରମୁଖ ଆନ୍ତର୍ଜାତିକ ବନ୍ଦର ଥିଲା ଯେଉଁଠାରୁ ଜାଭା ଓ ବାଲିକୁ ସିଧାସଳଖ ଜାହାଜ ଯାତ୍ରା କରୁଥିଲା।',
      subject,
      department,
      semester,
      paper,
      topic,
      language,
      approved: false,
      createdAt: now,
      updatedAt: now
    });
  }

  // Pattern 3: True / False
  if (patterns.includes('true_false')) {
    questions.push({
      question: language === 'odia' || language === 'bilingual'
        ? `ହାତୀଗୁମ୍ଫା ଶିଳାଲେଖରେ ସମ୍ରାଟ ଖାରବେଳଙ୍କ ଦ୍ୱାରା ଜୈନ ମୁନିମାନଙ୍କ ପାଇଁ ଗୁମ୍ଫା ନିର୍ମାଣର ଉଲ୍ଲେଖ ରହିଛି। (ସତ୍ୟ / ମିଥ୍ୟା)`
        : `The Hatigumpha Inscription mentions Emperor Kharavela excavating caves for Jain monks. (True/False)`,
      pattern: 'true_false',
      marks: 1,
      options: ['ସତ୍ୟ (True)', 'ମିଥ୍ୟା (False)'],
      correctAnswer: 'ସତ୍ୟ (True)',
      explanationCorrect: 'ଏହି ବିବୃତି ସତ୍ୟ। ଖାରବେଳ ଜୈନ ଧର୍ମର ମହାନ୍ ପୃଷ୍ଠପୋଷକ ଥିଲେ ଏବଂ କୁମାରୀ ପର୍ବତ (ଉଦୟଗିରି) ରେ ଅର୍ହତ ଓ ଶ୍ରମଣମାନଙ୍କ ପାଇଁ ୧୧୭ଟି ଗୁମ୍ଫା ଖୋଦନ କରାଇଥିଲେ।',
      subject,
      department,
      semester,
      paper,
      topic,
      language,
      approved: false,
      createdAt: now,
      updatedAt: now
    });
  }

  // Pattern 4: One Word
  if (patterns.includes('one_word')) {
    questions.push({
      question: language === 'odia' || language === 'bilingual'
        ? `ଓଡ଼ିଶାର କେଉଁ ମହାନ ସଂଗ୍ରାମୀଙ୍କୁ "ଭୂମିପୁତ୍ର" ଏବଂ ପ୍ରଥମ ମହାନ ଜାତୀୟ ପ୍ରତିରୋଧକାରୀ ଭାବେ ୧୮୧୭ରେ ସ୍ମରଣ କରାଯାଏ?`
        : `Which great warrior led the 1817 Paika Rebellion against the British East India Company in Odisha?`,
      pattern: 'one_word',
      marks: 1,
      correctAnswer: 'ବକ୍ସି ଜଗବନ୍ଧୁ ବିଦ୍ୟାଧର (Buxi Jagabandhu)',
      explanationCorrect: 'ବକ୍ସି ଜଗବନ୍ଧୁ ଖୋର୍ଦ୍ଧା ରାଜାଙ୍କ ସେନାପତି ଥିଲେ ଏବଂ ୧୮୧୭ ପାଇକ ବିଦ୍ରୋହର ସର୍ବମାନ୍ୟ ନେତା ଥିଲେ।',
      subject,
      department,
      semester,
      paper,
      topic,
      language,
      approved: false,
      createdAt: now,
      updatedAt: now
    });
  }

  // Pattern 5: 2 Marks (Short Answer)
  if (patterns.includes('short')) {
    questions.push({
      question: language === 'odia' || language === 'bilingual'
        ? `ଅଶୋକଙ୍କ ଧଉଳି ଓ ଜୌଗଡ଼ ଶୈଳାନୁଶାସନର ମୁଖ୍ୟ ବାର୍ତ୍ତା ସଂକ୍ଷେପରେ ବର୍ଣ୍ଣନା କର। (୫୦-୭୫ ଶବ୍ଦ)`
        : `Briefly describe the core message of Ashoka's Separate Rock Edicts at Dhauli and Jaugada. (50-75 words)`,
      pattern: 'short',
      marks: 2,
      correctAnswer: 'ମଡେଲ ଉତ୍ତର: "ସମସ୍ତ ପ୍ରଜା ମୋର ସନ୍ତାନ" (ସବେ ମୁନିସେ ପଜା ମମା)। ଅଶୋକ କଳିଙ୍ଗବାସୀଙ୍କୁ ଭୟମୁକ୍ତ କରିବା ଏବଂ ନ୍ୟାୟ ପ୍ରଦାନ ପାଇଁ ରାଜକର୍ମଚାରୀଙ୍କୁ ନିର୍ଦ୍ଦେଶ ଦେଇଥିଲେ।',
      modelAnswer: 'ଅଶୋକଙ୍କ ଧଉଳି ଓ ଜୌଗଡ଼ସ୍ଥିତ ସ୍ୱତନ୍ତ୍ର କଳିଙ୍ଗ ଶିଳାଲେଖରେ ସେ ଘୋଷଣା କରିଥିଲେ ଯେ "ସବେ ମୁନିସେ ପଜା ମମା" ଅର୍ଥାତ୍ ସମସ୍ତ ମଣିଷ ବା ପ୍ରଜା ମୋର ସନ୍ତାନ ସଦୃଶ। ଯୁଦ୍ଧପୀଡ଼ିତ କଳିଙ୍ଗ ପ୍ରଜାଙ୍କୁ ସ୍ନେହ, ଦୟା ଓ ନ୍ୟାୟ ପ୍ରଦାନ କରିବା ଏବଂ ଧର୍ମ ମହାମାତ୍ରମାନଙ୍କ ନିରପେକ୍ଷ କାର୍ଯ୍ୟ ପାଇଁ ଏଥିରେ ସ୍ପଷ୍ଟ ଆଦେଶ ଥିଲା।',
      keywords: ['ସବେ ମୁନିସେ ପଜା ମମା', 'ଧର୍ମ ମହାମାତ୍ର', 'ପିତୃତୁଲ୍ୟ ଶାସନ', 'ଧଉଳି-ଜୌଗଡ଼'],
      markingRubric: 'ମୂଳ ବାର୍ତ୍ତା ବର୍ଣ୍ଣନା (୧ ମାର୍କ), ଐତିହାସିକ ଗୁରୁତ୍ୱ ଓ ପ୍ରମାଣ (୧ ମାର୍କ)।',
      explanationCorrect: 'ଏହି ଶିଳାଲେଖଗୁଡ଼ିକ ଅଶୋକଙ୍କ ହିଂସା ପରିତ୍ୟାଗ ଓ କଲ୍ୟାଣକାରୀ ରାଷ୍ଟ୍ର ଧାରଣାର ପ୍ରତୀକ।',
      subject,
      department,
      semester,
      paper,
      topic,
      language,
      approved: false,
      createdAt: now,
      updatedAt: now
    });
  }

  // Pattern 6: 5 or 8 Marks (Long Answer)
  if (patterns.includes('long')) {
    questions.push({
      question: language === 'odia' || language === 'bilingual'
        ? `କଳିଙ୍ଗର ମହାନ ଐର ଖାରବେଳଙ୍କ ସାମରିକ ବିଜୟ ଏବଂ ସାଂସ୍କୃତିକ ଅବଦାନର ମୂଲ୍ୟାଙ୍କନ କର। (୨୫୦ ଶବ୍ଦ)`
        : `Evaluate the military conquests and cultural contributions of Emperor Kharavela of Kalinga. (250 words)`,
      pattern: 'long',
      marks: 5,
      correctAnswer: 'ମଡେଲ ଉତ୍ତର: ଖାରବେଳ ଚେଦି ବଂଶର ତୃତୀୟ ଶାସକ। ସେ ଶାତବାହନ, ମଗଧର ବୃହସ୍ପତିମିତ୍ରଙ୍କୁ ପରାସ୍ତ କରି କଳିଙ୍ଗ ଜିନ ଫେରାଇ ଆଣିଥିଲେ ଏବଂ ଜୈନ ଧର୍ମର ପ୍ରସାର କରିଥିଲେ।',
      modelAnswer: `ମହାମେଘବାହନ ଖାରବେଳ ପ୍ରାଚୀନ ଓଡ଼ିଶାର ଜଣେ ଯୁଗାନ୍ତକାରୀ ସମ୍ରାଟ ଥିଲେ। ତାଙ୍କ ହାତୀଗୁମ୍ଫା ଶିଳାଲେଖରୁ ତାଙ୍କ ୧୩ ବର୍ଷର କାର୍ଯ୍ୟାବଳୀ ଜଣାପଡ଼େ:
୧. ପ୍ରଥମ ଓ ଦ୍ୱିତୀୟ ବର୍ଷ: ରାଜଧାନୀ କଳିଙ୍ଗନଗରୀର ପୁନରୁଦ୍ଧାର ଏବଂ ପଶ୍ଚିମ ଦିଗରେ ଶାତବାହନ ରାଜା ଶାତକର୍ଣ୍ଣୀଙ୍କ ବିରୁଦ୍ଧରେ ସେନା ପ୍ରେରଣ।
୨. ଚତୁର୍ଥ ଓ ଅଷ୍ଟମ ବର୍ଷ: ବିଦର୍ଭ, ରାଠିକ ଓ ଭୋଜକମାନଙ୍କୁ ଦମନ କରିବା ସହ ଉତ୍ତର ଭାରତରେ ଗୋରଥଗିରି ଦୁର୍ଗ ଅବରୋଧ ଏବଂ ଯବନ ରାଜା ଡିମିଟ୍ରିୟସଙ୍କୁ ପରାଜିତ କରିବା।
୩. ଦ୍ୱାଦଶ ବର୍ଷ: ମଗଧ ଆକ୍ରମଣ କରି ରାଜା ବୃହସ୍ପତିମିତ୍ରଙ୍କୁ ପରାସ୍ତ କରିବା ଏବଂ ମହାପଦ୍ମ ନନ୍ଦ ନେଇଯାଇଥିବା ପବିତ୍ର 'କଳିଙ୍ଗ ଜିନ' ପ୍ରତିମାକୁ ସସମ୍ମାନ କଳିଙ୍ଗ ଫେରାଇ ଆଣିବା।
ସାଂସ୍କୃତିକ କ୍ଷେତ୍ରରେ ସେ ଗନ୍ଧର୍ବ ବେଦର ବିଶାରଦ ଥିଲେ ଏବଂ ଉଦୟଗିରିରେ ଶ୍ରମଣମାନଙ୍କ ପାଇଁ ୧୧୭ଟି ଗୁମ୍ଫା ଖୋଦନ କରାଇ ଧର୍ମ ନିରପେକ୍ଷତା ଓ ଜୈନ ଧର୍ମର ପୃଷ୍ଠପୋଷକତା କରିଥିଲେ।`,
      keywords: ['ହାତୀଗୁମ୍ଫା', 'ବୃହସ୍ପତିମିତ୍ର', 'କଳିଙ୍ଗ ଜିନ', 'ଉଦୟଗିରି ଗୁମ୍ଫା', 'ମହାମେଘବାହନ'],
      markingRubric: 'ପ୍ରାରମ୍ଭିକ ପରିଚୟ (୧ ମାର୍କ), ସାମରିକ ଅଭିଯାନ (୨ ମାର୍କ), ସାଂସ୍କୃତିକ ଓ ଧାର୍ମିକ କାର୍ଯ୍ୟ (୧.୫ ମାର୍କ), ଉପସଂହାର (୦.୫ ମାର୍କ)।',
      explanationCorrect: 'ଖାରବେଳଙ୍କ ରାଜତ୍ୱ କଳିଙ୍ଗ ଇତିହାସର ସ୍ୱର୍ଣ୍ଣିମ ଅଧ୍ୟାୟ ଭାବେ ସ୍ୱୀକୃତ।',
      subject,
      department,
      semester,
      paper,
      topic,
      language,
      approved: false,
      createdAt: now,
      updatedAt: now
    });
  }

  return questions.slice(0, Math.max(targetCount, 2));
}

// Call Google Gemini API
async function callGeminiAPI(options: GenerateOptions): Promise<Question[]> {
  const { text, subject, department, semester, paper, topic, language, patterns, targetCount, apiKey } = options;

  const prompt = `
You are an expert history professor and educational test creator for Odisha and Indian college curriculum.
Generate exactly ${targetCount} high-quality examination questions based on the following source material:
"${text}"

Parameters:
Subject: ${subject}
Topic: ${topic}
Paper: ${paper}
Semester: ${semester}
Language: ${language} (odia, english, or bilingual)
Patterns requested: ${patterns.join(', ')}

MANDATORY RULES:
1. For MCQ: Provide 4 distinct options, exactly 1 correct answer, in-depth explanation of why correct option is correct, and detailed explanations of why each of the 3 incorrect options is wrong.
2. For Fill in Blanks: Provide sentence with blank, correct answer, 4 choices, and explanation.
3. For True/False: Provide statement, correct result, and explanation.
4. For One Word: Question, concise answer, explanation.
5. For Short/Long Answers: Question, comprehensive model answer, keywords array, and marking rubric.
6. Strictly preserve historical factual accuracy (dates, places, figures, treaties). Never invent facts.
7. Return ONLY valid JSON array conforming to this schema (no extra prose or markdown code fence):
[
  {
    "question": "Odia and/or English question text",
    "pattern": "mcq" | "blanks" | "true_false" | "one_word" | "short" | "long",
    "marks": 1 | 2 | 5 | 8,
    "options": ["Option A", "Option B", "Option C", "Option D"], // for mcq & blanks
    "correctAnswer": "Exact matching string",
    "explanationCorrect": "Detailed explanation of correct answer",
    "explanationIncorrect": ["Why option 2 is wrong", "Why option 3 is wrong", "Why option 4 is wrong"],
    "modelAnswer": "Model answer for short or long questions",
    "keywords": ["keyword1", "keyword2"],
    "markingRubric": "Rubric details",
    "subject": "${subject}",
    "department": "${department}",
    "semester": "${semester}",
    "paper": "${paper}",
    "topic": "${topic}",
    "language": "${language}",
    "approved": false
  }
]
`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${apiKey}`;
  
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: 'application/json'
      }
    })
  });

  if (!response.ok) {
    throw new Error(`Gemini API error: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) return [];

  const parsed = JSON.parse(rawText);
  if (!Array.isArray(parsed)) return [];

  const now = new Date().toISOString();
  return parsed.map((item: any) => ({
    ...item,
    approved: false,
    createdAt: now,
    updatedAt: now
  }));
}

export type HistoryEra = 'ancient' | 'medieval' | 'modern' | 'odisha' | 'general';

export interface HistoryKnowledgeEntry {
  keywords: string[];
  era?: HistoryEra;
  role?: ConceptCategory;
  category?: 'city' | 'person' | 'year' | 'study' | 'place' | 'source' | 'general';
  evidenceSource?: string;
  disputedNote?: string;
  answerOdia: string;
  answerEng: string;
  reverseQuestionOdia?: string;
  reverseQuestionEng?: string;
  explanationOdia: string;
  explanationEng: string;
  distractorsOdia: string[];
  distractorsEng: string[];
}

export const ANCIENT_HISTORY_KNOWLEDGE: HistoryKnowledgeEntry[] = [
  {
    keywords: ['ରାମଚରିତ', 'ramacharita', 'ରାମ ଚରିତ', 'sandhyakar nandi', 'ସନ୍ଧ୍ୟାକର ନନ୍ଦୀ'],
    category: 'person',
    answerOdia: 'ସନ୍ଧ୍ୟାକର ନନ୍ଦୀ (Sandhyakar Nandi)',
    answerEng: 'Sandhyakar Nandi',
    reverseQuestionOdia: 'ପାଳ ରାଜା ରାମପାଳଙ୍କ ସମୟରେ ରଚିତ \'ରାମଚରିତ\'ର ରଚୟିତା କିଏ ଥିଲେ?',
    reverseQuestionEng: 'Who composed Ramacharita during the reign of Pala ruler Ramapala?',
    explanationOdia: 'ପାଳ ବଂଶର ରାଜା ରାମପାଳଙ୍କ ସମୟରେ କୈବର୍ତ୍ତ ବିଦ୍ରୋହ ଓ ପାଳ ବଂଶର ଇତିହାସ ଜାଣିବା ପାଇଁ ସନ୍ଧ୍ୟାକର ନନ୍ଦୀଙ୍କ \'ରାମଚରିତ\' ଏକ ପ୍ରମୁଖ ଐତିହାସିକ ସାହିତ୍ୟିକ ଉତ୍ସ।',
    explanationEng: 'Composed by Sandhyakar Nandi during the reign of Pala King Ramapala, Ramacharita provides authentic historical details about the Kaivarta rebellion and Pala rule.',
    distractorsOdia: ['କଲ୍ହଣ (Kalhana)', 'ବାଣଭଟ୍ଟ (Banabhatta)', 'ବିଲ୍ହଣ (Bilhana)'],
    distractorsEng: ['Kalhana', 'Banabhatta', 'Bilhana']
  },
  {
    keywords: ['ଭରହୁତ', 'bharhut', 'ଭରହୁତ ସ୍ତୂପ'],
    category: 'general',
    answerOdia: 'ଶୁଙ୍ଗ କାଳୀନ ଭାସ୍କର୍ଯ୍ୟ ଓ ବୌଦ୍ଧ (Shunga / Buddhist sculpture)',
    answerEng: 'Shunga Period Buddhist Sculpture & Art',
    reverseQuestionOdia: 'ମଧ୍ୟପ୍ରଦେଶର ପ୍ରସିଦ୍ଧ ଭରହୁତ ସ୍ତୂପ କେଉଁ କାଳର କଳା ଓ ଭାସ୍କର୍ଯ୍ୟ ପାଇଁ ବିଖ୍ୟାତ?',
    reverseQuestionEng: 'The Bharhut Stupa in Madhya Pradesh is renowned for which period of art and sculpture?',
    explanationOdia: 'ମଧ୍ୟପ୍ରଦେଶର ସତନା ଜିଲ୍ଲାରେ ଅବସ୍ଥିତ ଭରହୁତ ସ୍ତୂପ ଶୁଙ୍ଗ ଯୁଗର ବୌଦ୍ଧ ଭାସ୍କର୍ଯ୍ୟ, ଜାତକ କାହାଣୀର ପ୍ରସ୍ତର ଖୋଦେଇ ଏବଂ ପ୍ରତ୍ନତାତ୍ତ୍ୱିକ କଳା ପାଇଁ ସମଗ୍ର ଭାରତରେ ବିଖ୍ୟାତ।',
    explanationEng: 'Located in Madhya Pradesh, the Bharhut Stupa is celebrated for its exquisite Shunga period Buddhist stone carvings and Jataka representations.',
    distractorsOdia: ['ଗାନ୍ଧାର କଳା (Gandhara Art)', 'ମୌର୍ଯ୍ୟ କାଳୀନ ସ୍ତମ୍ଭ', 'ଦ୍ରାବିଡ଼ ସ୍ଥାପତ୍ୟ'],
    distractorsEng: ['Gandhara Art', 'Mauryan Pillar Art', 'Dravidian Architecture']
  },
  {
    keywords: ['ଦଶାବତାର', 'ଦେଓଗଡ଼', 'deogarh', 'dashavatara'],
    category: 'general',
    answerOdia: 'ଭଗବାନ ବିଷ୍ଣୁ (Lord Vishnu)',
    answerEng: 'Lord Vishnu',
    reverseQuestionOdia: 'ଗୁପ୍ତ ଯୁଗରେ ନିର୍ମିତ ଦେଓଗଡ଼ର ପ୍ରସିଦ୍ଧ ଦଶାବତାର ମନ୍ଦିର କେଉଁ ଦେବତାଙ୍କୁ ସମର୍ପିତ?',
    reverseQuestionEng: 'The Gupta-period Dashavatara Temple at Deogarh is dedicated to which deity?',
    explanationOdia: 'ଉତ୍ତର ପ୍ରଦେଶର ଝାନ୍ସୀ ନିକଟସ୍ଥ ଦେଓଗଡ଼ ଦଶାବତାର ମନ୍ଦିର ଗୁପ୍ତ ଯୁଗରେ ନିର୍ମିତ ଭଗବାନ ବିଷ୍ଣୁଙ୍କର ପ୍ରଥମ ପଞ୍ଚାୟତନ ଶୈଳୀର ପ୍ରସ୍ତର ମନ୍ଦିର।',
    explanationEng: 'The Dashavatara Temple at Deogarh (UP) is an iconic Gupta period temple dedicated to Lord Vishnu, featuring classic Panchayatana architecture.',
    distractorsOdia: ['ଭଗବାନ ଶିବ (Lord Shiva)', 'ଭଗବାନ ବୁଦ୍ଧ (Lord Buddha)', 'ସୂର୍ଯ୍ୟ ଦେବ (Sun God)'],
    distractorsEng: ['Lord Shiva', 'Lord Buddha', 'Sun God']
  },
  {
    keywords: ['ଦକ୍ଷିଣ ଭାରତ', 'ଐହୋଲ', 'aihole', 'pulakeshin', 'ପୁଲକେଶୀ'],
    category: 'source',
    answerOdia: 'ଐହୋଲ ଶିଳାଲେଖ (Aihole Inscription)',
    answerEng: 'Aihole Inscription of Pulakeshin II',
    reverseQuestionOdia: 'ଚାଲୁକ୍ୟ ନରେଶ ଦ୍ୱିତୀୟ ପୁଲକେଶୀଙ୍କ ଶାସନ ଓ ବିଜୟ ସମ୍ପର୍କରେ କେଉଁ ଶିଳାଲେଖରୁ ଜଣାପଡ଼େ?',
    reverseQuestionEng: 'Which inscription provides authoritative historical details about Chalukya King Pulakeshin II?',
    explanationOdia: 'ବାଦାମୀର ଚାଲୁକ୍ୟ ନରେଶ ଦ୍ୱିତୀୟ ପୁଲକେଶୀଙ୍କ ରାଜକବି ରବିକୀର୍ତ୍ତିଙ୍କ ଦ୍ୱାରା ୬୩୪ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ରଚିତ ଐହୋଲ ଶିଳାଲେଖ ଦକ୍ଷିଣ ଭାରତ ତଥା ହର୍ଷବର୍ଦ୍ଧନଙ୍କ ପରାଜୟର ଏକ ମୁଖ୍ୟ ଉତ୍ସ।',
    explanationEng: 'Composed by Jain poet Ravikirti in 634 CE, the Aihole Inscription provides authoritative historical records of Chalukya King Pulakeshin II in South India.',
    distractorsOdia: ['ହାତୀଗୁମ୍ଫା ଶିଳାଲେଖ', 'ପ୍ରୟାଗ ପ୍ରଶସ୍ତି', 'ଉତ୍ତରମେରୁର ଲେଖ'],
    distractorsEng: ['Hathigumpha Inscription', 'Prayag Prashasti', 'Uttiramerur Inscription']
  },
  {
    keywords: ['ବନ୍ଦର ନଗରୀ', 'ପୋତାଶ୍ରୟ', 'ଲୋଥାଲ', 'lothal', 'dockyard', 'ବନ୍ଦର'],
    category: 'place',
    answerOdia: 'ଲୋଥାଲ (Lothal)',
    answerEng: 'Lothal (Gujarat)',
    reverseQuestionOdia: 'ସିନ୍ଧୁ ସଭ୍ୟତାର ପ୍ରାଚୀନ କୃତ୍ରିମ ବନ୍ଦର ବା ଡକୟାର୍ଡ଼ କେଉଁ ସ୍ଥାନରୁ ଆବିଷ୍କୃତ ହୋଇଛି?',
    reverseQuestionEng: 'Which Indus Valley Civilization site is famous for its ancient brick dockyard and port?',
    explanationOdia: 'ଗୁଜରାଟର ଅହମଦାବାଦ ଜିଲ୍ଲାରେ ଭୋଗାଭା ନଦୀ କୂଳରେ ଅବସ୍ଥିତ ଲୋଥାଲ ସିନ୍ଧୁ ସଭ୍ୟତାର ଏକମାତ୍ର ଇଟା ନିର୍ମିତ ପ୍ରାଚୀନ କୃତ୍ରିମ ବନ୍ଦର ବା ଡକୟାର୍ଡ଼ ଥିଲା।',
    explanationEng: 'Excavated by S.R. Rao in Gujarat, Lothal was the world’s earliest known artificial dockyard and premier port of the Indus Valley Civilization.',
    distractorsOdia: ['କାଲିବଙ୍ଗାନ (Kalibangan)', 'ରୋପାର (Ropar)', 'ବନୱାଲୀ (Banawali)'],
    distractorsEng: ['Kalibangan', 'Ropar', 'Banawali']
  },
  {
    keywords: ['ହର୍ଷଚରିତ', 'harshacharita', 'ହର୍ଷ ଚରିତ', 'banabhatta', 'ବାଣଭଟ୍ଟ'],
    category: 'person',
    answerOdia: 'ବାଣଭଟ୍ଟ (Banabhatta)',
    answerEng: 'Banabhatta',
    reverseQuestionOdia: 'ସମ୍ରାଟ ହର୍ଷବର୍ଦ୍ଧନଙ୍କ ଜୀବନୀ ଗ୍ରନ୍ଥ \'ହର୍ଷଚରିତ\' କିଏ ରଚନା କରିଥିଲେ?',
    reverseQuestionEng: 'Who wrote Harshacharita, the biography of Emperor Harsha?',
    explanationOdia: 'କନୌଜର ସମ୍ରାଟ ହର୍ଷବର୍ଦ୍ଧନଙ୍କ ରାଜକବି ବାଣଭଟ୍ଟ \'ହର୍ଷଚରିତ\' ରଚନା କରିଥିଲେ, ଯାହା ପ୍ରାଚୀନ ଭାରତର ପ୍ରଥମ ଐତିହାସିକ ଜୀବନୀ ଗ୍ରନ୍ଥ।',
    explanationEng: 'Court poet Banabhatta composed Harshacharita, chronicling the biography and reign of Emperor Harsha.',
    distractorsOdia: ['ହରିଷେଣ (Harisena)', 'କଲ୍ହଣ (Kalhana)', 'ଅଶ୍ୱଘୋଷ (Ashvaghosha)'],
    distractorsEng: ['Harisena', 'Kalhana', 'Ashvaghosha']
  },
  {
    keywords: ['ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ', 'chandragupta maurya', 'mauryan empire', 'ମୌର୍ଯ୍ୟ ସାମ୍ରାଜ୍ୟ'],
    category: 'person',
    answerOdia: 'ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ (Chandragupta Maurya)',
    answerEng: 'Chandragupta Maurya',
    reverseQuestionOdia: 'ପ୍ରାଚୀନ ଭାରତରେ ମୌର୍ଯ୍ୟ ସାମ୍ରାଜ୍ୟର ପ୍ରତିଷ୍ଠାତା କିଏ ଥିଲେ?',
    reverseQuestionEng: 'Who founded the Mauryan Empire?',
    explanationOdia: 'ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ ଖ୍ରୀଷ୍ଟପୂର୍ବ ୩୨୧ ପାଖାପାଖି କୌଟିଲ୍ୟଙ୍କ ସହାୟତାରେ ନନ୍ଦ ବଂଶର ପତନ ଘଟାଇ ମୌର୍ଯ୍ୟ ସାମ୍ରାଜ୍ୟ ପ୍ରତିଷ୍ଠା କରିଥିଲେ।',
    explanationEng: 'Chandragupta Maurya founded the Mauryan Empire with the guidance of Kautilya by overthrowing the Nanda dynasty around 321 BCE.',
    distractorsOdia: ['ଅଶୋକ (Ashoka)', 'ବିନ୍ଦୁସାର (Bindusara)', 'ସମୁଦ୍ରଗୁପ୍ତ (Samudragupta)'],
    distractorsEng: ['Ashoka', 'Bindusara', 'Samudragupta']
  },
  {
    keywords: ['ଅର୍ଥଶାସ୍ତ୍ର', 'arthashastra', 'କୌଟିଲ୍ୟ', 'ଚାଣକ୍ୟ', 'kautilya', 'chanakya'],
    category: 'person',
    answerOdia: 'କୌଟିଲ୍ୟ (Kautilya)',
    answerEng: 'Kautilya',
    reverseQuestionOdia: 'ପ୍ରାଚୀନ ଭାରତର ପ୍ରସିଦ୍ଧ ରାଜନୀତି ଗ୍ରନ୍ଥ \'ଅର୍ଥଶାସ୍ତ୍ର\'ର ରଚୟିତା ଭାବେ କିଏ ପରିଚିତ?',
    reverseQuestionEng: 'Who is traditionally associated with the authorship of Arthashastra?',
    explanationOdia: 'ମୌର୍ଯ୍ୟ ସାମ୍ରାଜ୍ୟର ପ୍ରତିଷ୍ଠାତା ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟଙ୍କ ପ୍ରଧାନମନ୍ତ୍ରୀ କୌଟିଲ୍ୟ (ଚାଣକ୍ୟ) ରାଜନୀତି ଓ ପ୍ରଶାସନ ଉପରେ \'ଅର୍ଥଶାସ୍ତ୍ର\' ରଚନା କରିଥିଲେ।',
    explanationEng: 'Kautilya (Chanakya) is traditionally associated with authoring Arthashastra, the ancient Indian treatise on statecraft, economy, and administration.',
    distractorsOdia: ['ମେଗାସ୍ଥିନିସ (Megasthenes)', 'ପତଞ୍ଜଳି (Patanjali)', 'ବିଶାଖାଦତ୍ତ (Vishakhadatta)'],
    distractorsEng: ['Megasthenes', 'Patanjali', 'Vishakhadatta']
  },
  {
    keywords: ['ଅଶୋକ', 'ashoka', 'କଳିଙ୍ଗ ଯୁଦ୍ଧ', 'kalinga war'],
    category: 'person',
    answerOdia: 'ଅଶୋକ (Ashoka)',
    answerEng: 'Ashoka',
    reverseQuestionOdia: 'କେଉଁ ମୌର୍ଯ୍ୟ ସମ୍ରାଟ ଐତିହାସିକ କଳିଙ୍ଗ ଯୁଦ୍ଧ ଲଢ଼ିଥିଲେ?',
    reverseQuestionEng: 'Which Mauryan ruler fought the Kalinga War?',
    explanationOdia: 'ମୌର୍ଯ୍ୟ ସମ୍ରାଟ ଅଶୋକ ଖ୍ରୀଷ୍ଟପୂର୍ବ ୨୬୧ ରେ କଳିଙ୍ଗ ଯୁଦ୍ଧ ଲଢ଼ିଥିଲେ, ଯାହାର ଭୟାବହତା ପରେ ସେ ଧମ୍ମ ଓ ଅହିଂସା ମାର୍ଗ ଗ୍ରହଣ କରିଥିଲେ।',
    explanationEng: 'Mauryan Emperor Ashoka fought the Kalinga War in 261 BCE, after which he embraced Dhamma and non-violence.',
    distractorsOdia: ['ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ (Chandragupta Maurya)', 'ବିନ୍ଦୁସାର (Bindusara)', 'ଖାରବେଳ (Kharavela)'],
    distractorsEng: ['Chandragupta Maurya', 'Bindusara', 'Kharavela']
  },
  {
    keywords: ['୨୬୧', '261 bce', '261 bc'],
    category: 'year',
    answerOdia: 'ଖ୍ରୀଷ୍ଟପୂର୍ବ ୨୬୧ (261 BCE)',
    answerEng: '261 BCE',
    reverseQuestionOdia: 'ସମ୍ରାଟ ଅଶୋକଙ୍କ ପ୍ରସିଦ୍ଧ କଳିଙ୍ଗ ଯୁଦ୍ଧ କେଉଁ ବର୍ଷରେ ସଂଘଟିତ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which year did Emperor Ashoka fight the Kalinga War?',
    explanationOdia: 'ଖ୍ରୀଷ୍ଟପୂର୍ବ ୨୬୧ ରେ ଅଶୋକଙ୍କ ରାଜ୍ୟାଭିଷେକର ଅଷ୍ଟମ ବର୍ଷରେ କଳିଙ୍ଗ ଯୁଦ୍ଧ ସଂଘଟିତ ହୋଇଥିଲା (ତ୍ରୟୋଦଶ ଶିଳାଲେଖ)।',
    explanationEng: 'The Kalinga War was fought in 261 BCE during the eighth regnal year of Emperor Ashoka, recorded in Major Rock Edict XIII.',
    distractorsOdia: ['ଖ୍ରୀଷ୍ଟପୂର୍ବ ୩୨୧ (321 BCE)', 'ଖ୍ରୀଷ୍ଟପୂର୍ବ ୨୭୩ (273 BCE)', 'ଖ୍ରୀଷ୍ଟପୂର୍ବ ୧୮୫ (185 BCE)'],
    distractorsEng: ['321 BCE', '273 BCE', '185 BCE']
  },
  {
    keywords: ['ଇଣ୍ଡିକା', 'indica', 'ମେଗାସ୍ଥିନିସ', 'megasthenes'],
    category: 'person',
    answerOdia: 'ମେଗାସ୍ଥିନିସ (Megasthenes)',
    answerEng: 'Megasthenes',
    reverseQuestionOdia: 'ମୌର୍ଯ୍ୟ ଯୁଗର ପ୍ରସିଦ୍ଧ ବିବରଣୀ \'ଇଣ୍ଡିକା\' କିଏ ରଚନା କରିଥିଲେ?',
    reverseQuestionEng: 'Who authored Indica, the famous Greek account of Mauryan India?',
    explanationOdia: 'ଗ୍ରୀକ୍ ଶାସକ ସେଲ୍ୟୁକସ୍ ନିକେଟରଙ୍କ ରାଷ୍ଟ୍ରଦୂତ ମେଗାସ୍ଥିନିସ ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟଙ୍କ ଦରବାରରେ ରହି \'ଇଣ୍ଡିକା\' ଗ୍ରନ୍ଥ ରଚନା କରିଥିଲେ।',
    explanationEng: 'Greek ambassador Megasthenes recorded Mauryan society and Pataliputra municipal administration in his famous work Indica.',
    distractorsOdia: ['ଫାହିୟାନ (Fa-Hien)', 'ହ୍ୟୁଏନସାଂ (Hiuen Tsang)', 'ଅଲବେରୁନୀ (Al-Biruni)'],
    distractorsEng: ['Fa-Hien', 'Hiuen Tsang', 'Al-Biruni']
  },
  {
    keywords: ['ରାଜତରଙ୍ଗିଣୀ', 'rajatarangini', 'କଲ୍ହଣ', 'kalhana'],
    category: 'person',
    answerOdia: 'କଲ୍ହଣ (Kalhana)',
    answerEng: 'Kalhana',
    reverseQuestionOdia: 'କାଶ୍ମୀରର ଐତିହାସିକ ବିବରଣୀ \'ରାଜତରଙ୍ଗିଣୀ\'ର ରଚୟିତା କିଏ?',
    reverseQuestionEng: 'Who composed Rajatarangini, the chronicle of the kings of Kashmir?',
    explanationOdia: '୧୨ଶ ଶତାବ୍ଦୀରେ କବି କଲ୍ହଣ ସଂସ୍କୃତ ଭାଷାରେ \'ରାଜତରଙ୍ଗିଣୀ\' ରଚନା କରିଥିଲେ, ଯାହା କାଶ୍ମୀରର ପ୍ରାମାଣିକ ଐତିହାସିକ ତଥ୍ୟ ପ୍ରଦାନ କରେ।',
    explanationEng: 'Kalhana wrote Rajatarangini in 1148-1150 CE, widely regarded as India\'s first systematic historical chronicle covering the kings of Kashmir.',
    distractorsOdia: ['ସନ୍ଧ୍ୟାକର ନନ୍ଦୀ', 'ବାଣଭଟ୍ଟ', 'ବିଲ୍ହଣ'],
    distractorsEng: ['Sandhyakar Nandi', 'Banabhatta', 'Bilhana']
  },
  {
    keywords: ['ହାତୀଗୁମ୍ଫା', 'hathigumpha', 'ଖାରବେଳ', 'kharavela'],
    category: 'person',
    answerOdia: 'ମହାମେଘବାହନ ଖାରବେଳ (Kharavela)',
    answerEng: 'King Kharavela of Kalinga',
    reverseQuestionOdia: 'ଉଦୟଗିରିର ପ୍ରସିଦ୍ଧ ହାତୀଗୁମ୍ଫା ଶିଳାଲେଖ କେଉଁ କଳିଙ୍ଗ ସମ୍ରାଟଙ୍କ ସହିତ ସମ୍ପର୍କିତ?',
    reverseQuestionEng: 'The Hathigumpha Inscription at Udayagiri hills belongs to which Kalinga king?',
    explanationOdia: 'ଭୁବନେଶ୍ୱରସ୍ଥ ଉଦୟଗିରି ପାହାଡ଼ର ହାତୀଗୁମ୍ଫାରେ କଳିଙ୍ଗାଧିପତି ଖାରବେଳଙ୍କ ୧୩ ବର୍ଷର ଶାସନ ଓ ବିଜୟ ଅଭିଯାନ ସମ୍ପର୍କରେ ବ୍ରାହ୍ମୀ ଲିପିରେ ଖୋଦିତ ହୋଇଛି।',
    explanationEng: 'The Hathigumpha Inscription at Udayagiri hills records the biographical military achievements and public works of Kalinga King Kharavela.',
    distractorsOdia: ['ସମ୍ରାଟ ଅଶୋକ', 'ଗୌତମୀ ପୁତ୍ର ଶାତକର୍ଣ୍ଣୀ', 'ସମୁଦ୍ରଗୁପ୍ତ'],
    distractorsEng: ['Emperor Ashoka', 'Gautamiputra Satakarni', 'Samudragupta']
  },
  {
    keywords: ['ପ୍ରୟାଗ ପ୍ରଶସ୍ତି', 'prayag prashasti', 'ଆଲ୍ଲାହାବାଦ ପ୍ରଶସ୍ତି', 'ଆଲ୍ଲାହାବାଦ', 'ଆଲାହାବାଦ ପ୍ରଶସ୍ତି', 'ଆଲାହାବାଦ', 'ଆହ୍ଲାବାଦ', 'allahabad prashasti', 'allahabad pillar', 'ହରିଷେଣ', 'harisena'],
    era: 'ancient',
    role: 'author',
    category: 'person',
    evidenceSource: 'Prayag Prashasti (Allahabad Pillar Inscription, Lines 31-33)',
    answerOdia: 'ହରିଷେଣ (Harisena)',
    answerEng: 'Harisena',
    reverseQuestionOdia: 'ସମୁଦ୍ରଗୁପ୍ତଙ୍କ ବିଜୟଗାଥା ବର୍ଣ୍ଣିତ \'ଆଲ୍ଲାହାବାଦ / ପ୍ରୟାଗ ପ୍ରଶସ୍ତି\' କିଏ ରଚନା କରିଥିଲେ?',
    reverseQuestionEng: 'Who composed the Allahabad / Prayag Prashasti detailing the conquests of Samudragupta?',
    explanationOdia: 'ଗୁପ୍ତ ସମ୍ରାଟ ସମୁଦ୍ରଗୁପ୍ତଙ୍କ ଦରବାରୀ କବି ତଥା ମହାଦଣ୍ଡନାୟକ ହରିଷେଣଙ୍କ ଦ୍ୱାରା ସଂସ୍କୃତ ଚମ୍ପୁ ଶୈଳୀରେ ଆଲ୍ଲାହାବାଦ (ପ୍ରୟାଗ) ପ୍ରଶସ୍ତି ଲିଖିତ।',
    explanationEng: 'Court poet Harisena composed the Allahabad (Prayag) Prashasti celebrating the military triumphs of Samudragupta.',
    distractorsOdia: ['ରବିକୀର୍ତ୍ତି (Ravikirti)', 'ବାଣଭଟ୍ଟ (Banabhatta)', 'କାଳିଦାସ (Kalidasa)'],
    distractorsEng: ['Ravikirti', 'Banabhatta', 'Kalidasa']
  },
  {
    keywords: ['ପ୍ରୟାଗ ପ୍ରଶସ୍ତି', 'prayag prashasti', 'ଆଲ୍ଲାହାବାଦ ପ୍ରଶସ୍ତି', 'ଆଲାହାବାଦ ପ୍ରଶସ୍ତି', 'allahabad prashasti', 'allahabad pillar', 'samudragupta', 'ସମୁଦ୍ରଗୁପ୍ତ'],
    era: 'ancient',
    role: 'subject_ruler',
    category: 'person',
    evidenceSource: 'Prayag Prashasti (Allahabad Pillar Inscription of Samudragupta)',
    answerOdia: 'ସମୁଦ୍ରଗୁପ୍ତ (Samudragupta)',
    answerEng: 'Samudragupta',
    reverseQuestionOdia: 'ଆଲ୍ଲାହାବାଦ ପ୍ରଶସ୍ତିରେ କେଉଁ ଗୁପ୍ତ ସମ୍ରାଟଙ୍କ ବିଜୟ ଓ କୀର୍ତ୍ତି ବର୍ଣ୍ଣିତ ହୋଇଛି?',
    reverseQuestionEng: 'Whose victories and achievements are described in the Allahabad Prashasti?',
    explanationOdia: 'ଆଲ୍ଲାହାବାଦ (ପ୍ରୟାଗ) ପ୍ରଶସ୍ତିରେ ଗୁପ୍ତ ସମ୍ରାଟ ସମୁଦ୍ରଗୁପ୍ତଙ୍କ ଆର୍ଯ୍ୟାବର୍ତ୍ତ ଓ ଦକ୍ଷିଣାପଥ ବିଜୟ ତଥା ପ୍ରଶାସନିକ କୀର୍ତ୍ତି ବର୍ଣ୍ଣିତ ହୋଇଛି; ଏହାକୁ ହରିଷେଣ ରଚନା କରିଥିଲେ।',
    explanationEng: 'The Allahabad (Prayag) Prashasti records the military victories and political achievements of Gupta Emperor Samudragupta (composed by Harisena).',
    distractorsOdia: ['ପ୍ରଥମ ଚନ୍ଦ୍ରଗୁପ୍ତ (Chandragupta I)', 'ଦ୍ୱିତୀୟ ଚନ୍ଦ୍ରଗୁପ୍ତ (Chandragupta II)', 'ସ୍କନ୍ଦଗୁପ୍ତ (Skandagupta)'],
    distractorsEng: ['Chandragupta I', 'Chandragupta II', 'Skandagupta']
  },
  {
    keywords: ['ମାଦଳା ପାଞ୍ଜି', 'madala panji', 'ଶ୍ରୀଜଗନ୍ନାଥ ମନ୍ଦିର'],
    category: 'source',
    answerOdia: 'ମାଦଳା ପାଞ୍ଜି (Madala Panji)',
    answerEng: 'Madala Panji (Temple Chronicle)',
    reverseQuestionOdia: 'ପୁରୀ ଶ୍ରୀଜଗନ୍ନାଥ ମନ୍ଦିରର ପ୍ରାଚୀନ ତାଳପତ୍ର ଇତିହାସ ବିବରଣୀକୁ କଣ କୁହାଯାଏ?',
    reverseQuestionEng: 'What is the traditional palm-leaf chronicle of the Jagannath Temple at Puri called?',
    explanationOdia: 'ଶ୍ରୀକ୍ଷେତ୍ର ପୁରୀ ଜଗନ୍ନାଥ ମନ୍ଦିରର ତାଳପତ୍ର ଲେଖା \'ମାଦଳା ପାଞ୍ଜି\' ଓଡ଼ିଶାର ସୋମବଂଶ, ଗଙ୍ଗବଂଶ ଓ ସୂର୍ଯ୍ୟବଂଶୀ ଗଜପତି ଇତିହାସର ଏକ ପ୍ରମୁଖ ଉତ୍ସ।',
    explanationEng: 'The Madala Panji is the historical palm-leaf chronicle of the Jagannath Temple at Puri, detailing Odisha dynasties and religious traditions.',
    distractorsOdia: ['କୈଫିୟତ', 'ତବାକତ୍-ଇ-ନାସିରୀ', 'ରାଜମାଳା'],
    distractorsEng: ['Kaifiyat', 'Tabaqat-i-Nasiri', 'Rajmala']
  },
  {
    keywords: ['ମୁଦ୍ରା', 'coin', 'numismatics', 'ମୁଦ୍ରାତତ୍ତ୍ୱ'],
    category: 'study',
    answerOdia: 'ମୁଦ୍ରାତତ୍ତ୍ୱ (Numismatics)',
    answerEng: 'Numismatics',
    reverseQuestionOdia: 'ପ୍ରାଚୀନ ମୁଦ୍ରାଗୁଡ଼ିକର ଅଧ୍ୟୟନକୁ କଣ କୁହାଯାଏ?',
    reverseQuestionEng: 'What is the scientific study of ancient coins called?',
    explanationOdia: 'ପ୍ରାଚୀନ ମୁଦ୍ରାଗୁଡ଼ିକର ବୈଜ୍ଞାନିକ ଅଧ୍ୟୟନକୁ \'ମୁଦ୍ରାତତ୍ତ୍ୱ\' (Numismatics) କୁହାଯାଏ, ଯାହା ରାଜବଂଶ, ଅର୍ଥନୀତି ଓ ତାରିଖ ନିରୂପଣରେ ସହାୟକ ହୁଏ।',
    explanationEng: 'Numismatics is the scientific study of ancient coins, inscriptions on coinage, metallurgy, and economic history.',
    distractorsOdia: ['ଅଭିଲେଖ ତତ୍ତ୍ୱ (Epigraphy)', 'ଲିପିତତ୍ତ୍ୱ (Paleography)', 'ପ୍ରତ୍ନତତ୍ତ୍ୱ (Archaeology)'],
    distractorsEng: ['Epigraphy', 'Paleography', 'Archaeology']
  },
  {
    keywords: ['ଲିପି', 'ପ୍ରାଚୀନ ଲିପି', 'paleography', 'palaeography', 'ଲିପିତତ୍ତ୍ୱ'],
    category: 'study',
    answerOdia: 'ଲିପିତତ୍ତ୍ୱ / ପ୍ରତ୍ନଲିପି ବିଜ୍ଞାନ (Paleography)',
    answerEng: 'Paleography',
    reverseQuestionOdia: 'ପ୍ରାଚୀନ ଲିପିଗୁଡ଼ିକର ଅଧ୍ୟୟନକୁ କଣ କୁହାଯାଏ?',
    reverseQuestionEng: 'What is the study of ancient scripts and historical handwriting called?',
    explanationOdia: 'ପ୍ରାଚୀନ ଲିପି, ହସ୍ତାକ୍ଷର ଓ ଅକ୍ଷର ବିବର୍ତ୍ତନର ଅଧ୍ୟୟନକୁ \'ଲିପିତତ୍ତ୍ୱ\' (Paleography) କୁହାଯାଏ।',
    explanationEng: 'Paleography is the study of ancient scripts, writing systems, and historical handwriting forms.',
    distractorsOdia: ['ଅଭିଲେଖ ତତ୍ତ୍ୱ (Epigraphy)', 'ମୁଦ୍ରାତତ୍ତ୍ୱ (Numismatics)', 'ପ୍ରତ୍ନତତ୍ତ୍ୱ (Archaeology)'],
    distractorsEng: ['Epigraphy', 'Numismatics', 'Archaeology']
  },
  {
    keywords: ['ଶିଳାଲେଖ', 'ଅଭିଲେଖ', 'inscription', 'epigraphy', 'ଅଭିଲେଖ ତତ୍ତ୍ୱ'],
    category: 'study',
    answerOdia: 'ଅଭିଲେଖ ତତ୍ତ୍ୱ (Epigraphy)',
    answerEng: 'Epigraphy',
    reverseQuestionOdia: 'ଶିଳା, ସ୍ତମ୍ଭ ଓ ତାମ୍ରପତ୍ରରେ ଖୋଦିତ ଅଭିଲେଖଗୁଡ଼ିକର ଅଧ୍ୟୟନକୁ କଣ କୁହାଯାଏ?',
    reverseQuestionEng: 'What is the study of inscriptions carved on stone pillars and copper plates called?',
    explanationOdia: 'ଶିଳା, ସ୍ତମ୍ଭ ଓ ତାମ୍ରପତ୍ରରେ ଖୋଦିତ ପ୍ରାଚୀନ ଅଭିଲେଖଗୁଡ଼ିକର ଅଧ୍ୟୟନକୁ \'ଅଭିଲେଖ ତତ୍ତ୍ୱ\' (Epigraphy) କୁହାଯାଏ।',
    explanationEng: 'Epigraphy is the study of inscriptions carved on stone pillars, rocks, temple walls, and copper plates.',
    distractorsOdia: ['ମୁଦ୍ରାତତ୍ତ୍ୱ (Numismatics)', 'ଲିପିତତ୍ତ୍ୱ (Paleography)', 'ପ୍ରତ୍ନତତ୍ତ୍ୱ (Archaeology)'],
    distractorsEng: ['Numismatics', 'Paleography', 'Archaeology']
  },
  {
    keywords: ['ପ୍ରତ୍ନତତ୍ତ୍ୱ', 'excavation', 'archaeology', 'ଖନନ'],
    category: 'study',
    answerOdia: 'ପ୍ରତ୍ନତତ୍ତ୍ୱ (Archaeology)',
    answerEng: 'Archaeology',
    reverseQuestionOdia: 'ଭୂ-ଖନନ ଦ୍ୱାରା ପ୍ରାପ୍ତ ପ୍ରାଚୀନ ଭୌତିକ ଅବଶେଷର ଅଧ୍ୟୟନକୁ କଣ କୁହାଯାଏ?',
    reverseQuestionEng: 'What is the study of human history through the excavation of material remains called?',
    explanationOdia: 'ଭୂ-ଖନନ ଦ୍ୱାରା ପ୍ରାପ୍ତ ପ୍ରାଚୀନ ଭୌତିକ ଅବଶେଷ, ଅସ୍ତ୍ରଶସ୍ତ୍ର, ମୃତ୍ତିକା ପାତ୍ର ଓ ସ୍ଥାପତ୍ୟର ଅଧ୍ୟୟନକୁ ପ୍ରତ୍ନତତ୍ତ୍ୱ କୁହାଯାଏ।',
    explanationEng: 'Archaeology is the study of human history and prehistory through the excavation and analysis of material artifacts.',
    distractorsOdia: ['ମୁଦ୍ରାତତ୍ତ୍ୱ (Numismatics)', 'ଅଭିଲେଖ ତତ୍ତ୍ୱ (Epigraphy)', 'ଭୂତତ୍ତ୍ୱ (Geology)'],
    distractorsEng: ['Numismatics', 'Epigraphy', 'Geology']
  },
  {
    keywords: ['ଫାହିୟାନ', 'fa-hien', 'faxian', 'chinese buddhist pilgrim', 'ଚୀନା ବୌଦ୍ଧ ପରିବ୍ରାଜକ', 'ଦ୍ୱିତୀୟ ଚନ୍ଦ୍ରଗୁପ୍ତ', 'chandragupta ii'],
    era: 'ancient',
    role: 'traveller',
    category: 'person',
    evidenceSource: 'Fo-Kwo-Ki (Record of Buddhistic Kingdoms by Fa-Hien)',
    answerOdia: 'ଫାହିୟାନ (Fa-Hien)',
    answerEng: 'Fa-Hien (Faxian)',
    reverseQuestionOdia: 'ଦ୍ୱିତୀୟ ଚନ୍ଦ୍ରଗୁପ୍ତଙ୍କ ରାଜତ୍ୱ କାଳରେ କେଉଁ ଚୀନା ବୌଦ୍ଧ ପରିବ୍ରାଜକ ଭାରତ ଆସିଥିଲେ?',
    reverseQuestionEng: 'Which Chinese Buddhist pilgrim visited India during the reign of Chandragupta II?',
    explanationOdia: 'ଚୀନା ବୌଦ୍ଧ ପରିବ୍ରାଜକ ଫାହିୟାନ ଦ୍ୱିତୀୟ ଚନ୍ଦ୍ରଗୁପ୍ତ (ବିକ୍ରମାଦିତ୍ୟ)ଙ୍କ ରାଜତ୍ୱ କାଳରେ ଭାରତ ଭ୍ରମଣ କରିଥିଲେ।',
    explanationEng: 'Chinese Buddhist pilgrim Fa-Hien visited India during the Gupta reign of Chandragupta II (Vikramaditya).',
    distractorsOdia: ['ହ୍ୟୁଏନସାଂ (Hiuen Tsang)', 'ଇତ୍‌ସିଙ୍ଗ (I-Tsing)', 'ମେଗାସ୍ଥିନିସ (Megasthenes)'],
    distractorsEng: ['Hiuen Tsang', 'I-Tsing', 'Megasthenes']
  },
  {
    keywords: ['ଫାହିୟାନ', 'fa-hien', 'faxian', 'ଦ୍ୱିତୀୟ ଚନ୍ଦ୍ରଗୁପ୍ତ', 'chandragupta ii'],
    era: 'ancient',
    role: 'reigning_ruler',
    category: 'person',
    evidenceSource: 'Gupta Period Travel Account of Fa-Hien (c. 399–412 CE)',
    answerOdia: 'ଦ୍ୱିତୀୟ ଚନ୍ଦ୍ରଗୁପ୍ତ (Chandragupta II)',
    answerEng: 'Chandragupta II (Vikramaditya)',
    reverseQuestionOdia: 'ଚୀନା ପରିବ୍ରାଜକ ଫାହିୟାନ କେଉଁ ଗୁପ୍ତ ସମ୍ରାଟଙ୍କ ରାଜତ୍ୱ କାଳରେ ଭାରତ ଭ୍ରମଣ କରିଥିଲେ?',
    reverseQuestionEng: 'During whose reign did the Chinese pilgrim Fa-Hien visit India?',
    explanationOdia: 'ଚୀନା ପରିବ୍ରାଜକ ଫାହିୟାନ ଗୁପ୍ତ ସମ୍ରାଟ ଦ୍ୱିତୀୟ ଚନ୍ଦ୍ରଗୁପ୍ତ (ବିକ୍ରମାଦିତ୍ୟ)ଙ୍କ ରାଜତ୍ୱ କାଳରେ ଭାରତ ଆସି ଗୁପ୍ତ ସାମ୍ରାଜ୍ୟର ସୁଶାସନ ବର୍ଣ୍ଣନା କରିଥିଲେ।',
    explanationEng: 'Chinese pilgrim Fa-Hien visited India during the reign of Gupta Emperor Chandragupta II (Vikramaditya).',
    distractorsOdia: ['ସମୁଦ୍ରଗୁପ୍ତ (Samudragupta)', 'କୁମାରଗୁପ୍ତ (Kumaragupta I)', 'ସ୍କନ୍ଦଗୁପ୍ତ (Skandagupta)'],
    distractorsEng: ['Samudragupta', 'Kumaragupta I', 'Skandagupta']
  },
  {
    keywords: ['ହ୍ୟୁଏନସାଂ', 'hiuen tsang', 'xuanzang', 'ସି-ୟୁ-କି', 'si-yu-ki', 'chinese traveller', 'ହର୍ଷବର୍ଦ୍ଧନଙ୍କ ସମୟରେ', 'harsha reign'],
    era: 'ancient',
    role: 'traveller',
    category: 'person',
    evidenceSource: 'Si-Yu-Ki (Great Tang Records on the Western Regions)',
    answerOdia: 'ହ୍ୟୁଏନସାଂ (Hiuen Tsang)',
    answerEng: 'Hiuen Tsang (Xuanzang)',
    reverseQuestionOdia: 'ହର୍ଷବର୍ଦ୍ଧନଙ୍କ ସମୟରେ ଭାରତ ଆସିଥିବା କେଉଁ ଚୀନା ପରିବ୍ରାଜକ \'ସି-ୟୁ-କି\' ରଚନା କରିଥିଲେ?',
    reverseQuestionEng: 'Which Chinese traveller visited India during Harsha\'s reign and wrote Si-Yu-Ki?',
    explanationOdia: 'ହର୍ଷବର୍ଦ୍ଧନଙ୍କ ସମୟରେ ଭାରତ ଆସିଥିବା ଚୀନା ପରିବ୍ରାଜକ ହ୍ୟୁଏନସାଂ \'ସି-ୟୁ-କି\' ଗ୍ରନ୍ଥ ରଚନା କରିଥିଲେ ଏବଂ ଓଡ଼ିଶାର ପୁଷ୍ପଗିରି ଓ ଚେଳିତାଲୋ ବର୍ଣ୍ଣନା କରିଥିଲେ।',
    explanationEng: 'Hiuen Tsang visited India during Emperor Harsha\'s reign and authored Si-Yu-Ki, describing Odisha\'s Buddhist centers.',
    distractorsOdia: ['ଫାହିୟାନ (Fa-Hien)', 'ମେଗାସ୍ଥିନିସ (Megasthenes)', 'ଅଲବେରୁନୀ (Al-Biruni)'],
    distractorsEng: ['Fa-Hien', 'Megasthenes', 'Al-Biruni']
  },
  {
    keywords: ['ହ୍ୟୁଏନସାଂ', 'hiuen tsang', 'xuanzang', 'ହର୍ଷବର୍ଦ୍ଧନ', 'harshavardhana'],
    era: 'ancient',
    role: 'reigning_ruler',
    category: 'person',
    evidenceSource: 'Si-Yu-Ki & Banabhatta\'s Harshacharita',
    answerOdia: 'ହର୍ଷବର୍ଦ୍ଧନ (Harshavardhana)',
    answerEng: 'Harshavardhana',
    reverseQuestionOdia: 'ଚୀନା ପରିବ୍ରାଜକ ହ୍ୟୁଏନସାଂ କେଉଁ ସମ୍ରାଟଙ୍କ ରାଜତ୍ୱ କାଳରେ ଭାରତ ଭ୍ରମଣ କରିଥିଲେ?',
    reverseQuestionEng: 'During whose reign did Hiuen Tsang visit India?',
    explanationOdia: 'ଚୀନା ପରିବ୍ରାଜକ ହ୍ୟୁଏନସାଂ (Xuanzang) କନୌଜର ସମ୍ରାଟ ହର୍ଷବର୍ଦ୍ଧନଙ୍କ ରାଜତ୍ୱ କାଳରେ ଭାରତ ଭ୍ରମଣ କରିଥିଲେ ଏବଂ କନୌଜ ମହାସଭାରେ ଯୋଗ ଦେଇଥିଲେ।',
    explanationEng: 'Chinese Buddhist scholar Hiuen Tsang visited India during the reign of Emperor Harshavardhana of Kannauj.',
    distractorsOdia: ['ସମୁଦ୍ରଗୁପ୍ତ (Samudragupta)', 'ଅଶୋକ (Ashoka)', 'କନିଷ୍କ (Kanishka)'],
    distractorsEng: ['Samudragupta', 'Ashoka', 'Kanishka']
  },
  {
    keywords: ['capital of india', 'new delhi', 'delhi is the capital', 'ଭାରତର ରାଜଧାନୀ'],
    category: 'city',
    answerOdia: 'ନୂଆଦିଲ୍ଲୀ (New Delhi)',
    answerEng: 'New Delhi',
    reverseQuestionOdia: 'ଭାରତର ରାଜଧାନୀ କେଉଁ ସହର?',
    reverseQuestionEng: 'Which city is the capital of India?',
    explanationOdia: 'ନୂଆଦିଲ୍ଲୀ (ଦିଲ୍ଲୀ) ଭାରତର ରାଜଧାନୀ ଅଟେ।',
    explanationEng: 'New Delhi is the capital of India.',
    distractorsOdia: ['ମୁମ୍ବାଇ (Mumbai)', 'କୋଲକାତା (Kolkata)', 'ଚେନ୍ନାଇ (Chennai)'],
    distractorsEng: ['Mumbai', 'Kolkata', 'Chennai']
  },
  {
    keywords: ['ସର୍ବପ୍ରଥମେ ଶିଳାଲେଖ ପାଠୋଦ୍ଧାର', 'ଶିଳାଲେଖ ପାଠୋଦ୍ଧାର', 'deciphered ashokan', 'deciphered brahmi', 'deciphered inscriptions in india', 'james prinsep', 'ଜେମ୍ସ ପ୍ରିନ୍ସେପ୍'],
    category: 'person',
    answerOdia: 'ଜେମ୍ସ ପ୍ରିନ୍ସେପ୍ (James Prinsep)',
    answerEng: 'James Prinsep',
    reverseQuestionOdia: '୧୮୩୭ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ଭାରତରେ ସର୍ବପ୍ରଥମେ ବ୍ରାହ୍ମୀ ଓ ଖରୋଷ୍ଠୀ ଶିଳାଲେଖ ପାଠୋଦ୍ଧାର କରିଥିବା ବ୍ୟକ୍ତି କିଏ?',
    reverseQuestionEng: 'Who first deciphered the Ashokan Brahmi and Kharoshthi inscriptions in India (1837)?',
    explanationOdia: '୧୮୩୭ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ଜେମ୍ସ ପ୍ରିନ୍ସେପ୍ ଭାରତରେ ସର୍ବପ୍ରଥମେ ଅଶୋକଙ୍କ ବ୍ରାହ୍ମୀ ଓ ଖରୋଷ୍ଠୀ ଶିଳାଲେଖଗୁଡ଼ିକର ପାଠୋଦ୍ଧାର କରିଥିଲେ।',
    explanationEng: 'James Prinsep deciphered the Ashokan Brahmi and Kharoshthi inscriptions in 1837 CE, unlocking ancient Indian epigraphic history.',
    distractorsOdia: ['ଆଲେକଜାଣ୍ଡାର କନିଂହାମ (Alexander Cunningham)', 'ଜନ୍ ମାର୍ଶାଲ (John Marshall)', 'ଦୟାରାମ ସାହାନୀ (Dayaram Sahni)'],
    distractorsEng: ['Alexander Cunningham', 'John Marshall', 'Dayaram Sahni']
  },
  {
    keywords: ['ଅଧିକାଂଶ ଶିଳାଲେଖ କେଉଁ ଲିପି', 'ଅଶୋକଙ୍କ ଅଧିକାଂଶ ଶିଳାଲେଖ', 'ashokan inscriptions script', 'brahmi script', 'ବ୍ରାହ୍ମୀ ଲିପି'],
    category: 'general',
    answerOdia: 'ବ୍ରାହ୍ମୀ (Brahmi)',
    answerEng: 'Brahmi',
    reverseQuestionOdia: 'ସମ୍ରାଟ ଅଶୋକଙ୍କ ଅଧିକାଂଶ ଶିଳାଲେଖ କେଉଁ ଲିପିରେ ଲିଖିତ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which script were most of Emperor Ashoka\'s inscriptions written?',
    explanationOdia: 'ସମ୍ରାଟ ଅଶୋକଙ୍କ ଅଧିକାଂଶ ଶିଳାଲେଖ ବ୍ରାହ୍ମୀ ଲିପିରେ (ବାମରୁ ଡାହାଣକୁ) ଲିଖିତ ହୋଇଥିଲା, ଯେତେବେଳେ ଉତ୍ତର-ପଶ୍ଚିମ ଭାରତରେ ଖରୋଷ୍ଠୀ, ଗ୍ରୀକ୍ ଓ ଆରାମାଇକ୍ ଲିପି ବ୍ୟବହୃତ ହୋଇଥିଲା।',
    explanationEng: 'Most of Emperor Ashoka\'s inscriptions across the Indian subcontinent were written in the Brahmi script (while Kharoshthi, Greek, and Aramaic were used in the northwest).',
    distractorsOdia: ['ଖରୋଷ୍ଠୀ (Kharoshthi)', 'ଗ୍ରୀକ୍ (Greek)', 'ଆରାମାଇକ୍ (Aramaic)'],
    distractorsEng: ['Kharoshthi', 'Greek', 'Aramaic']
  },
  {
    keywords: ['ହରପ୍ପା', 'harappa', 'ଦୟାରାମ ସାହାନୀ', 'dayaram sahni', '୧୯୨୧'],
    category: 'person',
    answerOdia: 'ଦୟାରାମ ସାହାନୀ (Dayaram Sahni)',
    answerEng: 'Dayaram Sahni (1921)',
    reverseQuestionOdia: '୧୯୨୧ ମସିହାରେ ସିନ୍ଧୁ ସଭ୍ୟତାର ପ୍ରଥମ ନଗରୀ \'ହରପ୍ପା\' କିଏ ଆବିଷ୍କାର କରିଥିଲେ?',
    reverseQuestionEng: 'Who discovered the Indus Valley site of Harappa in 1921?',
    explanationOdia: '୧୯୨୧ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ପ୍ରତ୍ନତତ୍ତ୍ୱବିତ୍ ଦୟାରାମ ସାହାନୀ ପଞ୍ଜାବର ରାଭୀ ନଦୀ କୂଳରେ ହରପ୍ପା ସଭ୍ୟତା ଆବିଷ୍କାର କରିଥିଲେ।',
    explanationEng: 'Archaeologist Dayaram Sahni excavated Harappa on the banks of the Ravi River in 1921 CE.',
    distractorsOdia: ['ରାଖାଲଦାସ ବାନାର୍ଜୀ (R.D. Banerji)', 'ଏସ୍.ଆର୍. ରାଓ (S.R. Rao)', 'ଜନ୍ ମାର୍ଶାଲ (John Marshall)'],
    distractorsEng: ['R.D. Banerji', 'S.R. Rao', 'John Marshall']
  },
  {
    keywords: ['ମୋହେଞ୍ଜୋଦାରୋ', 'mohenjo-daro', 'mohenjodaro', 'ରାଖାଲଦାସ ବାନାର୍ଜୀ', 'r.d. banerji', '୧୯୨୨'],
    category: 'person',
    answerOdia: 'ରାଖାଲଦାସ ବାନାର୍ଜୀ (R.D. Banerji)',
    answerEng: 'R.D. Banerji',
    reverseQuestionOdia: '୧୯୨୨ ମସିହାରେ ସିନ୍ଧୁ ସଭ୍ୟତାର \'ମୋହେଞ୍ଜୋଦାରୋ\' ନଗରୀ କିଏ ଆବିଷ୍କାର କରିଥିଲେ?',
    reverseQuestionEng: 'Who discovered the Indus Valley site of Mohenjo-daro in 1922?',
    explanationOdia: '୧୯୨୨ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ପ୍ରତ୍ନତତ୍ତ୍ୱବିତ୍ ରାଖାଲଦାସ ବାନାର୍ଜୀ ସିନ୍ଧୁ ନଦୀ କୂଳରେ ମୋହେଞ୍ଜୋଦାରୋ ଆବିଷ୍କାର କରିଥିଲେ।',
    explanationEng: 'R.D. Banerji discovered Mohenjo-daro on the banks of the Indus River in 1922 CE.',
    distractorsOdia: ['ଦୟାରାମ ସାହାନୀ (Dayaram Sahni)', 'ଏସ୍.ଆର୍. ରାଓ (S.R. Rao)', 'ଆଲେକଜାଣ୍ଡାର କନିଂହାମ (Alexander Cunningham)'],
    distractorsEng: ['Dayaram Sahni', 'S.R. Rao', 'Alexander Cunningham']
  },
  {
    keywords: ['ଭାରତୀୟ ପ୍ରତ୍ନତତ୍ତ୍ୱର ଜନକ', 'ପ୍ରତ୍ନତତ୍ତ୍ୱର ଜନକ', 'father of indian archaeology', 'କନିଂହାମ', 'cunningham'],
    category: 'person',
    answerOdia: 'ଆଲେକଜାଣ୍ଡାର କନିଂହାମ (Alexander Cunningham)',
    answerEng: 'Alexander Cunningham',
    reverseQuestionOdia: 'ଭାରତୀୟ ପ୍ରତ୍ନତତ୍ତ୍ୱର ଜନକ ଭାବେ କିଏ ପରିଚିତ?',
    reverseQuestionEng: 'Who is known as the Father of Indian Archaeology?',
    explanationOdia: 'ଭାରତୀୟ ପ୍ରତ୍ନତାତ୍ତ୍ୱିକ ସର୍ବେକ୍ଷଣ (ASI)ର ପ୍ରଥମ ମହାନିର୍ଦ୍ଦେଶକ ଆଲେକଜାଣ୍ଡାର କନିଂହାମଙ୍କୁ \'ଭାରତୀୟ ପ୍ରତ୍ନତତ୍ତ୍ୱର ଜନକ\' କୁହାଯାଏ।',
    explanationEng: 'Alexander Cunningham, the first Director-General of the Archaeological Survey of India, is regarded as the Father of Indian Archaeology.',
    distractorsOdia: ['ଜନ୍ ମାର୍ଶାଲ (John Marshall)', 'ଜେମ୍ସ ପ୍ରିନ୍ସେପ୍ (James Prinsep)', 'ମର୍ଟିମର ହ୍ୱିଲର (Mortimer Wheeler)'],
    distractorsEng: ['John Marshall', 'James Prinsep', 'Mortimer Wheeler']
  },
  {
    keywords: ['ସର୍ବପ୍ରାଚୀନ ବେଦ', 'ସର୍ବପ୍ରାଚୀନ ଧାର୍ମିକ', 'ଋଗ୍ବେଦ', 'rigveda', 'oldest veda', 'earliest veda'],
    category: 'source',
    answerOdia: 'ଋଗ୍‌ବେଦ (Rigveda)',
    answerEng: 'Rigveda',
    reverseQuestionOdia: 'ଭାରତୀୟ ସାହିତ୍ୟ ତଥା ବିଶ୍ୱର ସର୍ବପ୍ରାଚୀନ ବେଦ କେଉଁଟି?',
    reverseQuestionEng: 'Which is the oldest Veda and earliest religious text of India?',
    explanationOdia: 'ଋଗ୍‌ବେଦ ହେଉଛି ଭାରତର ସର୍ବପୁରାତନ ବୈଦିକ ଗ୍ରନ୍ଥ, ଯେଉଁଥିରେ ୧୦୨୮ ଟି ସୂକ୍ତ ଓ ୧୦ ଟି ମଣ୍ଡଳ ରହିଛି।',
    explanationEng: 'The Rigveda is the oldest Vedic text, containing 1028 hymns across 10 mandalas describing early Vedic society.',
    distractorsOdia: ['ସାମବେଦ (Samaveda)', 'ଯଜୁର୍ବେଦ (Yajurveda)', 'ଅଥର୍ବବେଦ (Atharvaveda)'],
    distractorsEng: ['Samaveda', 'Yajurveda', 'Atharvaveda']
  },
  {
    keywords: ['ଅଲବେରୁନୀ', 'al-biruni', 'albiruni', 'ତହକିକ-ଇ-ହିନ୍ଦ', 'କିତାବ-ଉଲ-ହିନ୍ଦ', 'kitab-ul-hind', 'tahqiq-i-hind'],
    category: 'person',
    answerOdia: 'ଅଲବେରୁନୀ (Al-Biruni)',
    answerEng: 'Al-Biruni',
    reverseQuestionOdia: 'ପ୍ରସିଦ୍ଧ ଗ୍ରନ୍ଥ \'କିତାବ-ଉଲ-ହିନ୍ଦ\' (ତହକିକ-ଇ-ହିନ୍ଦ)ର ରଚୟିତା କିଏ?',
    reverseQuestionEng: 'Who authored Kitab-ul-Hind (Tahqiq-i-Hind)?',
    explanationOdia: 'ଏକାଦଶ ଶତାବ୍ଦୀର ବିଦ୍ୱାନ ଅଲବେରୁନୀ ଭାରତୀୟ ସମାଜ, ବିଜ୍ଞାନ ଓ ସଂସ୍କୃତି ଉପରେ \'କିତାବ-ଉଲ-ହିନ୍ଦ\' (ତହକିକ-ଇ-ହିନ୍ଦ) ରଚନା କରିଥିଲେ।',
    explanationEng: 'Al-Biruni authored Kitab-ul-Hind (Tahqiq-i-Hind) in Arabic, providing an analytical account of 11th-century Indian society and sciences.',
    distractorsOdia: ['ଇବନ ବତୁତା (Ibn Battuta)', 'ମେଗାସ୍ଥିନିସ (Megasthenes)', 'ଅମୀର ଖୁସ୍ରୁ (Amir Khusrau)'],
    distractorsEng: ['Ibn Battuta', 'Megasthenes', 'Amir Khusrau']
  },
  {
    keywords: ['ମୁଦ୍ରାରାକ୍ଷସ', 'mudrarakshasa', 'ବିଶାଖାଦତ୍ତ', 'vishakhadatta'],
    category: 'person',
    answerOdia: 'ବିଶାଖାଦତ୍ତ (Vishakhadatta)',
    answerEng: 'Vishakhadatta',
    reverseQuestionOdia: 'ମୌର୍ଯ୍ୟ ସାମ୍ରାଜ୍ୟ ପ୍ରତିଷ୍ଠା ସମ୍ପର୍କିତ ନାଟକ \'ମୁଦ୍ରାରାକ୍ଷସ\'ର ରଚୟିତା କିଏ?',
    reverseQuestionEng: 'Who wrote the Sanskrit play Mudrarakshasa?',
    explanationOdia: 'ବିଶାଖାଦତ୍ତଙ୍କ ରଚିତ \'ମୁଦ୍ରାରାକ୍ଷସ\' ନାଟକରୁ ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ ଓ ଚାଣକ୍ୟଙ୍କ ଦ୍ୱାରା ନନ୍ଦ ବଂଶ ଉଚ୍ଛେଦର ବିବରଣୀ ମିଳେ।',
    explanationEng: 'Vishakhadatta wrote Mudrarakshasa, dramatizing Chandragupta Maurya and Chanakya\'s overthrow of the Nanda dynasty.',
    distractorsOdia: ['କାଳିଦାସ (Kalidasa)', 'ବାଣଭଟ୍ଟ (Banabhatta)', 'ଶୂଦ୍ରକ (Shudraka)'],
    distractorsEng: ['Kalidasa', 'Banabhatta', 'Shudraka']
  },
  {
    keywords: ['ଜୁନାଗଡ଼', 'ଗିରନାର', 'junagadh', 'girnar', 'ରୁଦ୍ରଦାମନ', 'rudradaman'],
    era: 'ancient',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Junagadh (Girnar) Sanskrit Rock Inscription of Rudradaman I (c. 150 CE)',
    answerOdia: 'ରୁଦ୍ରଦାମନ (Rudradaman I)',
    answerEng: 'Rudradaman I',
    reverseQuestionOdia: 'ସଂସ୍କୃତ ଭାଷାରେ ଲିଖିତ ପ୍ରଥମ ଦୀର୍ଘ ଜୁନାଗଡ଼ (ଗିରନାର) ଶିଳାଲେଖ କେଉଁ ଶକ ରାଜାଙ୍କର ଅଟେ?',
    reverseQuestionEng: 'The Junagadh (Girnar) Rock Inscription in classical Sanskrit was issued by which Shaka ruler?',
    explanationOdia: 'ଶକ କ୍ଷତ୍ରପ ପ୍ରଥମ ରୁଦ୍ରଦାମନଙ୍କ ଜୁନାଗଡ଼ ଶିଳାଲେଖ (୧୫୦ ଖ୍ରୀଷ୍ଟାବ୍ଦ) ବିଶୁଦ୍ଧ ସଂସ୍କୃତ ଭାଷାରେ ଖୋଦିତ ଭାରତର ପ୍ରଥମ ଦୀର୍ଘ ଶିଳାଲେଖ ଏବଂ ସୁଦର୍ଶନ ହ୍ରଦର ଇତିହାସ ବର୍ଣ୍ଣନା କରେ।',
    explanationEng: 'Shaka ruler Rudradaman I issued the Junagadh (Girnar) Rock Inscription (c. 150 CE), India\'s earliest major inscription in chaste Sanskrit.',
    distractorsOdia: ['ଖାରବେଳ (Kharavela)', 'କନିଷ୍କ (Kanishka)', 'ସମୁଦ୍ରଗୁପ୍ତ (Samudragupta)'],
    distractorsEng: ['Kharavela', 'Kanishka', 'Samudragupta']
  },
  // --- Role-separated Script vs Language, Inscription Authors & Multi-Era Entries (Ancient, Medieval, Modern, Odisha) ---
  {
    keywords: ['ଅଶୋକଙ୍କ ଅଧିକାଂଶ ଶିଳାଲେଖ କେଉଁ ଭାଷା', 'ଅଶୋକଙ୍କ ଶିଳାଲେଖ', 'ashokan inscriptions', 'ashoka\'s inscriptions', 'ashoka edicts', 'ପ୍ରାକୃତ ଭାଷା', 'prakrit'],
    era: 'ancient',
    role: 'language',
    category: 'general',
    evidenceSource: 'Major & Minor Rock Edicts of Ashoka (Prakrit dialects in Brahmi/Kharoshthi)',
    answerOdia: 'ପ୍ରାକୃତ (Prakrit)',
    answerEng: 'Prakrit',
    reverseQuestionOdia: 'ସମ୍ରାଟ ଅଶୋକଙ୍କ ଅଧିକାଂଶ ଶିଳାଲେଖ କେଉଁ ଭାଷାରେ ରଚିତ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which language were most of Emperor Ashoka\'s inscriptions composed?',
    explanationOdia: 'ସମ୍ରାଟ ଅଶୋକଙ୍କ ଅଧିକାଂଶ ଶିଳାଲେଖ ସାଧାରଣ ଲୋକଙ୍କ ବୋଧଗମ୍ୟ \'ପ୍ରାକୃତ\' ଭାଷାରେ ରଚିତ ହୋଇଥିଲା (ମୁଖ୍ୟତଃ ବ୍ରାହ୍ମୀ ଲିପିରେ)।',
    explanationEng: 'Most of Emperor Ashoka\'s edicts were composed in Prakrit (commonly written in the Brahmi script) so ordinary subjects could understand them.',
    distractorsOdia: ['ସଂସ୍କୃତ (Sanskrit)', 'ପାଲି (Pali)', 'ତାମିଲ (Tamil)'],
    distractorsEng: ['Sanskrit', 'Pali', 'Tamil']
  },
  {
    keywords: ['ଐହୋଲ ପ୍ରଶସ୍ତିର ରଚୟିତା', 'aihole inscription author', 'composed aihole', 'ରବିକୀର୍ତ୍ତି', 'ravikirti'],
    era: 'ancient',
    role: 'author',
    category: 'person',
    evidenceSource: 'Aihole Meguti Temple Inscription (634 CE) by Ravikirti',
    answerOdia: 'ରବିକୀର୍ତ୍ତି (Ravikirti)',
    answerEng: 'Ravikirti',
    reverseQuestionOdia: 'ଚାଲୁକ୍ୟ ନରେଶ ଦ୍ୱିତୀୟ ପୁଲକେଶୀଙ୍କ \'ଐହୋଲ ପ୍ରଶସ୍ତି\' କିଏ ରଚନା କରିଥିଲେ?',
    reverseQuestionEng: 'Who composed the Aihole Inscription of Chalukya King Pulakeshin II?',
    explanationOdia: 'ବାଦାମୀର ଚାଲୁକ୍ୟ ରାଜା ଦ୍ୱିତୀୟ ପୁଲକେଶୀଙ୍କ ଦରବାରୀ ଜୈନ କବି ରବିକୀର୍ତ୍ତି ୬୩୪ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ଐହୋଲ ପ୍ରଶସ୍ତି ରଚନା କରିଥିଲେ।',
    explanationEng: 'Ravikirti, the court poet of Chalukya ruler Pulakeshin II, composed the Aihole Inscription in 634 CE.',
    distractorsOdia: ['ହରିଷେଣ (Harisena)', 'ବାଣଭଟ୍ଟ (Banabhatta)', 'କାଳିଦାସ (Kalidasa)'],
    distractorsEng: ['Harisena', 'Banabhatta', 'Kalidasa']
  },
  {
    keywords: ['ଐହୋଲ', 'aihole inscription', 'pulakeshin', 'ପୁଲକେଶୀ'],
    era: 'ancient',
    role: 'subject_ruler',
    category: 'person',
    evidenceSource: 'Aihole Inscription (634 CE) of Chalukya King Pulakeshin II',
    answerOdia: 'ଦ୍ୱିତୀୟ ପୁଲକେଶୀ (Pulakeshin II)',
    answerEng: 'Pulakeshin II',
    reverseQuestionOdia: 'ଐହୋଲ ଶିଳାଲେଖରେ କେଉଁ ଚାଲୁକ୍ୟ ସମ୍ରାଟଙ୍କ ବିଜୟ ଓ କୀର୍ତ୍ତି ବର୍ଣ୍ଣିତ ହୋଇଛି?',
    reverseQuestionEng: 'Whose victories are described in the Aihole Inscription?',
    explanationOdia: 'ଐହୋଲ ଶିଳାଲେଖରେ ବାଦାମୀର ଚାଲୁକ୍ୟ ସମ୍ରାଟ ଦ୍ୱିତୀୟ ପୁଲକେଶୀଙ୍କ ବିଜୟ ତଥା ହର୍ଷବର୍ଦ୍ଧନଙ୍କ ଉପରେ ତାଙ୍କର ବିଜୟ ବର୍ଣ୍ଣିତ ଅଛି।',
    explanationEng: 'The Aihole Inscription celebrates the military victories of Chalukya Emperor Pulakeshin II, including his defeat of Harshavardhana.',
    distractorsOdia: ['ହର୍ଷବର୍ଦ୍ଧନ (Harshavardhana)', 'ପ୍ରଥମ ନରସିଂହବର୍ମନ', 'ରାଜେନ୍ଦ୍ର ଚୋଳ'],
    distractorsEng: ['Harshavardhana', 'Narasimhavarman I', 'Rajendra Chola I']
  },
  // Medieval India
  {
    keywords: ['ତରାଇନର ପ୍ରଥମ ଯୁଦ୍ଧ', 'first battle of tarain', 'ତରାଇନ୍ ପ୍ରଥମ'],
    era: 'medieval',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'Tabaqat-i-Nasiri & Prithviraj Raso (1191 CE)',
    answerOdia: '୧୧୯୧ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1191 CE)',
    answerEng: '1191 CE',
    reverseQuestionOdia: 'ପୃଥ୍ୱୀରାଜ ଚୌହାନ ଓ ମହମ୍ମଦ ଘୋରୀଙ୍କ ମଧ୍ୟରେ ତରାଇନର ପ୍ରଥମ ଯୁଦ୍ଧ କେବେ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which year was the First Battle of Tarain fought between Prithviraj Chauhan and Muhammad Ghori?',
    explanationOdia: '୧୧୯୧ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ତରାଇନର ପ୍ରଥମ ଯୁଦ୍ଧରେ ପୃଥ୍ୱୀରାଜ ଚୌହାନ ମହମ୍ମଦ ଘୋରୀଙ୍କୁ ପରାସ୍ତ କରିଥିଲେ।',
    explanationEng: 'The First Battle of Tarain was fought in 1191 CE, in which Prithviraj Chauhan defeated Muhammad Ghori.',
    distractorsOdia: ['୧୧୯୨ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1192 CE)', '୧୧୯୪ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1194 CE)', '୧୨୦୬ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1206 CE)'],
    distractorsEng: ['1192 CE', '1194 CE', '1206 CE']
  },
  {
    keywords: ['ଇକତା ବ୍ୟବସ୍ଥା', 'iqta system', 'ଇକତା ପ୍ରଥା', 'iltutmish', 'ଇଲତୁତମିସ'],
    era: 'medieval',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Delhi Sultanate Administrative Records (Iltutmish, r. 1211–1236 CE)',
    answerOdia: 'ଇଲତୁତମିସ (Iltutmish)',
    answerEng: 'Iltutmish',
    reverseQuestionOdia: 'ଦିଲ୍ଲୀ ସଲତନତରେ ସଂଗଠିତ \'ଇକତା ବ୍ୟବସ୍ଥା\' (Iqta System) କିଏ ପ୍ରବର୍ତ୍ତନ କରିଥିଲେ?',
    reverseQuestionEng: 'Who institutionalized the Iqta system in the Delhi Sultanate?',
    explanationOdia: 'ଦିଲ୍ଲୀ ସଲତନତର ପ୍ରକୃତ ପ୍ରତିଷ୍ଠାତା ଶମସୁଦ୍ଦିନ ଇଲତୁତମିସ ପ୍ରଶାସନିକ ଓ ରାଜସ୍ୱ ସଂଗ୍ରହ ପାଇଁ \'ଇକତା ବ୍ୟବସ୍ଥା\' ପ୍ରବର୍ତ୍ତନ କରିଥିଲେ।',
    explanationEng: 'Sultan Iltutmish institutionalized the Iqta land-revenue assignment system in the Delhi Sultanate.',
    distractorsOdia: ['କୁତୁବୁଦ୍ଦିନ ଆଇବାକ (Qutb-ud-din Aibak)', 'ବାଲବନ (Balban)', 'ଆଲାଉଦ୍ଦିନ ଖିଲଜୀ (Alauddin Khalji)'],
    distractorsEng: ['Qutb-ud-din Aibak', 'Balban', 'Alauddin Khalji']
  },
  {
    keywords: ['ପାନିପଥର ପ୍ରଥମ ଯୁଦ୍ଧ', 'first battle of panipat', 'ପାନିପଥ ପ୍ରଥମ'],
    era: 'medieval',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'Baburnama (April 21, 1526 CE)',
    answerOdia: '୧୫୨୬ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1526 CE)',
    answerEng: '1526 CE',
    reverseQuestionOdia: 'ବାବର ଓ ଇବ୍ରାହିମ ଲୋଦୀଙ୍କ ମଧ୍ୟରେ ପାନିପଥର ପ୍ରଥମ ଯୁଦ୍ଧ କେବେ ସଂଘଟିତ ହୋଇଥିଲା?',
    reverseQuestionEng: 'When was the First Battle of Panipat fought between Babur and Ibrahim Lodi?',
    explanationOdia: '୧୫୨୬ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ପାନିପଥର ପ୍ରଥମ ଯୁଦ୍ଧରେ ବାବର ଇବ୍ରାହିମ ଲୋଦୀଙ୍କୁ ପରାସ୍ତ କରି ଭାରତରେ ମୋଗଲ ସାମ୍ରାଜ୍ୟ ପ୍ରତିଷ୍ଠା କରିଥିଲେ।',
    explanationEng: 'Fought in 1526 CE, Babur defeated Ibrahim Lodi in the First Battle of Panipat and founded the Mughal Empire in India.',
    distractorsOdia: ['୧୫୨୭ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1527 CE)', '୧୫୫୬ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1556 CE)', '୧୭୬୧ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1761 CE)'],
    distractorsEng: ['1527 CE', '1556 CE', '1761 CE']
  },
  {
    keywords: ['ଆଇନ-ଇ-ଆକବରୀ', 'ain-i-akbari', 'ଆକବରନାମା', 'akbarnama', 'ଅବୁଲ ଫଜଲ', 'abul fazl'],
    era: 'medieval',
    role: 'author',
    category: 'person',
    evidenceSource: 'Akbarnama / Ain-i-Akbari by Abul Fazl Allami',
    answerOdia: 'ଅବୁଲ ଫଜଲ (Abul Fazl)',
    answerEng: 'Abul Fazl',
    reverseQuestionOdia: 'ମୋଗଲ ଯୁଗର ପ୍ରସିଦ୍ଧ ଗ୍ରନ୍ଥ \'ଆଇନ-ଇ-ଆକବରୀ\' ଓ \'ଆକବରନାମା\'ର ରଚୟିତା କିଏ?',
    reverseQuestionEng: 'Who authored Ain-i-Akbari and Akbarnama?',
    explanationOdia: 'ସମ୍ରାଟ ଆକବରଙ୍କ ନବରତ୍ନଙ୍କ ମଧ୍ୟରୁ ଅନ୍ୟତମ ଅବୁଲ ଫଜଲ ପାର୍ସୀ ଭାଷାରେ \'ଆକବରନାମା\' ଏବଂ ଏହାର ତୃତୀୟ ଖଣ୍ଡ \'ଆଇନ-ଇ-ଆକବରୀ\' ରଚନା କରିଥିଲେ।',
    explanationEng: 'Abul Fazl, Akbar\'s court historian, authored Akbarnama and its third volume, Ain-i-Akbari, in Persian.',
    distractorsOdia: ['ବଦାୟୁନୀ (Badauni)', 'ନିଜାମୁଦ୍ଦିନ ଅହମଦ', 'ଫୈଜୀ (Faizi)'],
    distractorsEng: ['Badauni', 'Nizamuddin Ahmad', 'Faizi']
  },
  {
    keywords: ['ମନସବଦାରୀ', 'mansabdari', 'ଆକବର', 'akbar'],
    era: 'medieval',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Ain-i-Akbari (Mughal Mansabdari Grading System under Akbar)',
    answerOdia: 'ସମ୍ରାଟ ଆକବର (Akbar)',
    answerEng: 'Emperor Akbar',
    reverseQuestionOdia: 'ମୋଗଲ ସାମ୍ରାଜ୍ୟରେ ସାମରିକ ଓ ବେସାମରିକ \'ମନସବଦାରୀ ପ୍ରଥା\' କିଏ ପ୍ରବର୍ତ୍ତନ କରିଥିଲେ?',
    reverseQuestionEng: 'Which Mughal emperor introduced the Mansabdari system?',
    explanationOdia: 'ମୋଗଲ ସମ୍ରାଟ ଆକବର ୧୫୭୧ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ଜାତ (Zat) ଓ ସୱାର (Sawar) ଆଧାରିତ ମନସବଦାରୀ ପ୍ରଶାସନିକ ବ୍ୟବସ୍ଥା ପ୍ରବର୍ତ୍ତନ କରିଥିଲେ।',
    explanationEng: 'Mughal Emperor Akbar introduced the Mansabdari administrative and military ranking system based on Zat and Sawar.',
    distractorsOdia: ['ବାବର (Babur)', 'ଜାହାଙ୍ଗୀର (Jahangir)', 'ଔରଙ୍ଗଜେବ (Aurangzeb)'],
    distractorsEng: ['Babur', 'Jahangir', 'Aurangzeb']
  },
  {
    keywords: ['ବିଜୟନଗର ସାମ୍ରାଜ୍ୟ', 'vijayanagara empire', 'ହରିହର', 'ବୁକ୍କା', 'harihara'],
    era: 'medieval',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Sangama Dynasty Foundation Inscriptions (1336 CE)',
    answerOdia: 'ହରିହର ଓ ବୁକ୍କା ରାୟ (Harihara I & Bukka Raya I)',
    answerEng: 'Harihara I and Bukka Raya I',
    reverseQuestionOdia: '୧୩୩୬ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ଦକ୍ଷିଣ ଭାରତରେ ବିଜୟନଗର ସାମ୍ରାଜ୍ୟ କିଏ ପ୍ରତିଷ୍ଠା କରିଥିଲେ?',
    reverseQuestionEng: 'Who founded the Vijayanagara Empire in 1336 CE?',
    explanationOdia: 'ସଙ୍ଗମ ବଂଶର ଦୁଇ ଭାଇ ପ୍ରଥମ ହରିହର ଓ ପ୍ରଥମ ବୁକ୍କା ରାୟ ୧୩୩୬ ଖ୍ରୀଷ୍ଟାବ୍ଦରେ ତୁଙ୍ଗଭଦ୍ରା ନଦୀ କୂଳରେ ବିଜୟନଗର ସାମ୍ରାଜ୍ୟ ପ୍ରତିଷ୍ଠା କରିଥିଲେ।',
    explanationEng: 'Brothers Harihara I and Bukka Raya I of the Sangama dynasty founded the Vijayanagara Empire in 1336 CE.',
    distractorsOdia: ['କୃଷ୍ଣଦେବ ରାୟ (Krishnadevaraya)', 'ଦେବରାୟ ଦ୍ୱିତୀୟ', 'ମହମ୍ମଦ ବିନ ତୁଗଲକ'],
    distractorsEng: ['Krishnadevaraya', 'Deva Raya II', 'Muhammad bin Tughluq']
  },
  // Modern India
  {
    keywords: ['ପଲାଶୀ ଯୁଦ୍ଧ', 'battle of plassey', 'ପଲାଶୀ'],
    era: 'modern',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'British East India Company Bengal Records (23 June 1757)',
    answerOdia: '୧୭୫୭ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1757 CE)',
    answerEng: '1757 CE',
    reverseQuestionOdia: 'ରବର୍ଟ କ୍ଲାଇଭ ଓ ସିରାଜ-ଉଦ-ଦୌଲାଙ୍କ ମଧ୍ୟରେ ଐତିହାସିକ ପଲାଶୀ ଯୁଦ୍ଧ କେବେ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which year was the Battle of Plassey fought?',
    explanationOdia: '୧୭୫୭ ମସିହା ଜୁନ ୨୩ ତାରିଖରେ ପଲାଶୀ ଯୁଦ୍ଧରେ ବ୍ରିଟିଶ ଇଷ୍ଟ ଇଣ୍ଡିଆ କମ୍ପାନୀ ବଙ୍ଗ ନବାବ ସିରାଜ-ଉଦ-ଦୌଲାଙ୍କୁ ପରାସ୍ତ କରିଥିଲା।',
    explanationEng: 'The Battle of Plassey was fought on 23 June 1757, establishing British political dominance in Bengal.',
    distractorsOdia: ['୧୭୬୪ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1764 CE)', '୧୭୬୧ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1761 CE)', '୧୮୫୭ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1857 CE)'],
    distractorsEng: ['1764 CE', '1761 CE', '1857 CE']
  },
  {
    keywords: ['ବକ୍ସର ଯୁଦ୍ଧ', 'battle of buxar', 'ବକ୍ସର'],
    era: 'modern',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'Bengal Military Consultations & Treaty of Allahabad Context (1764 CE)',
    answerOdia: '୧୭୬୪ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1764 CE)',
    answerEng: '1764 CE',
    reverseQuestionOdia: 'ହେକ୍ଟର ମୁନରୋଙ୍କ ନେତୃତ୍ୱରେ ବ୍ରିଟିଶ ସେନା ଓ ମିଳିତ ଭାରତୀୟ ଶକ୍ତି ମଧ୍ୟରେ ବକ୍ସର ଯୁଦ୍ଧ କେବେ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which year was the Battle of Buxar fought?',
    explanationOdia: '୧୭୬୪ ମସିହା ଅକ୍ଟୋବର ୨୨ ତାରିଖରେ ବକ୍ସର ଯୁଦ୍ଧରେ ବ୍ରିଟିଶ ସେନା ବିଜୟୀ ହୋଇ ବଙ୍ଗ, ବିହାର ଓ ଓଡ଼ିଶାର ଦିୱାନୀ ଅଧିକାର ପାଇବାର ମାର୍ଗ ପ୍ରଶସ୍ତ କରିଥିଲା।',
    explanationEng: 'Fought in 1764 CE, the British victory at the Battle of Buxar led directly to the Treaty of Allahabad and Diwani rights.',
    distractorsOdia: ['୧୭୫୭ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1757 CE)', '୧୭୬୫ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1765 CE)', '୧୭୭୩ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1773 CE)'],
    distractorsEng: ['1757 CE', '1765 CE', '1773 CE']
  },
  {
    keywords: ['ଚିରସ୍ଥାୟୀ ବନ୍ଦୋବସ୍ତ', 'permanent settlement', 'cornwallis', 'ଲର୍ଡ଼ କର୍ଣ୍ଣୱାଲିସ'],
    era: 'modern',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Bengal Permanent Settlement Regulation I of 1793',
    answerOdia: 'ଲର୍ଡ଼ କର୍ଣ୍ଣୱାଲିସ (Lord Cornwallis)',
    answerEng: 'Lord Cornwallis',
    reverseQuestionOdia: '୧୭୯୩ ମସିହାରେ ବଙ୍ଗ, ବିହାର ଓ ଓଡ଼ିଶାରେ \'ଚିରସ୍ଥାୟୀ ବନ୍ଦୋବସ୍ତ\' କିଏ ପ୍ରବର୍ତ୍ତନ କରିଥିଲେ?',
    reverseQuestionEng: 'Who introduced the Permanent Settlement of Bengal in 1793?',
    explanationOdia: 'ଗଭର୍ଣ୍ଣର ଜେନେରାଲ ଲର୍ଡ଼ କର୍ଣ୍ଣୱାଲିସ ୧୭୯୩ ମସିହାରେ ଜମିଦାରୀ ଆଧାରିତ ଚିରସ୍ଥାୟୀ ବନ୍ଦୋବସ୍ତ ପ୍ରବର୍ତ୍ତନ କରିଥିଲେ।',
    explanationEng: 'Governor-General Lord Cornwallis introduced the Permanent Settlement in 1793 across Bengal, Bihar, and parts of Odisha.',
    distractorsOdia: ['ୱାରେନ ହେଷ୍ଟିଙ୍ଗସ (Warren Hastings)', 'ଲର୍ଡ଼ ୱେଲେସଲୀ (Lord Wellesley)', 'ଥମାସ ମୁନରୋ (Thomas Munro)'],
    distractorsEng: ['Warren Hastings', 'Lord Wellesley', 'Thomas Munro']
  },
  {
    keywords: ['ଭାରତୀୟ ଜାତୀୟ କଂଗ୍ରେସ ପ୍ରତିଷ୍ଠା', 'indian national congress founded', 'indian national congress', 'କଂଗ୍ରେସ ପ୍ରତିଷ୍ଠା'],
    era: 'modern',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'Proceedings of the First Indian National Congress, Bombay (Dec 1885)',
    answerOdia: '୧୮୮୫ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1885 CE)',
    answerEng: '1885 CE',
    reverseQuestionOdia: 'ଭାରତୀୟ ଜାତୀୟ କଂଗ୍ରେସ (INC) କେଉଁ ମସିହାରେ ପ୍ରତିଷ୍ଠିତ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which year was the Indian National Congress founded?',
    explanationOdia: 'ଏ.ଓ. ହ୍ୟୁମଙ୍କ ଉଦ୍ୟମରେ ୧୮୮୫ ମସିହା ଡିସେମ୍ବର ୨୮ରେ ବମ୍ବେଠାରେ ଉମେଶ ଚନ୍ଦ୍ର ବାନାର୍ଜୀଙ୍କ ସଭାପତିତ୍ୱରେ ଭାରତୀୟ ଜାତୀୟ କଂଗ୍ରେସ ପ୍ରତିଷ୍ଠିତ ହୋଇଥିଲା।',
    explanationEng: 'The Indian National Congress was founded in December 1885 in Bombay with A.O. Hume as key organizer and W.C. Bonnerjee as president.',
    distractorsOdia: ['୧୮୫୭ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1857 CE)', '୧୯୦୫ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1905 CE)', '୧୯୦୬ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1906 CE)'],
    distractorsEng: ['1857 CE', '1905 CE', '1906 CE']
  },
  {
    keywords: ['ବ୍ରହ୍ମ ସମାଜ', 'brahmo samaj', 'ରାଜା ରାମମୋହନ ରାୟ', 'ram mohan roy'],
    era: 'modern',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Brahmo Sabha / Brahmo Samaj Foundation Record, Calcutta (1828 CE)',
    answerOdia: 'ରାଜା ରାମମୋହନ ରାୟ (Raja Ram Mohan Roy)',
    answerEng: 'Raja Ram Mohan Roy',
    reverseQuestionOdia: '୧୮୨୮ ମସିହାରେ \'ବ୍ରହ୍ମ ସମାଜ\' କିଏ ପ୍ରତିଷ୍ଠା କରିଥିଲେ?',
    reverseQuestionEng: 'Who founded the Brahmo Samaj in 1828?',
    explanationOdia: 'ଆଧୁନିକ ଭାରତର ନବଜାଗରଣର ଜନକ ରାଜା ରାମମୋହନ ରାୟ ୧୮୨୮ ମସିହାରେ କଲିକତାରେ ବ୍ରହ୍ମ ସମାଜ ପ୍ରତିଷ୍ଠା କରିଥିଲେ।',
    explanationEng: 'Social reformer Raja Ram Mohan Roy founded the Brahmo Samaj in Calcutta in 1828 to promote monotheism and social reform.',
    distractorsOdia: ['ସ୍ୱାମୀ ଦୟାନନ୍ଦ ସରସ୍ୱତୀ', 'ସ୍ୱାମୀ ବିବେକାନନ୍ଦ', 'ଈଶ୍ୱରଚନ୍ଦ୍ର ବିଦ୍ୟାସାଗର'],
    distractorsEng: ['Swami Dayananda Saraswati', 'Swami Vivekananda', 'Ishwar Chandra Vidyasagar']
  },
  {
    keywords: ['ବଙ୍ଗଭଙ୍ଗ', 'partition of bengal', 'curzon'],
    era: 'modern',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'Government of India Home Department Proclamation (1905)',
    answerOdia: '୧୯୦୫ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1905 CE)',
    answerEng: '1905 CE',
    reverseQuestionOdia: 'ଭାଇସରାୟ ଲର୍ଡ଼ କର୍ଜନଙ୍କ ସମୟରେ ବଙ୍ଗଭଙ୍ଗ କେଉଁ ବର୍ଷ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which year did the Partition of Bengal take place?',
    explanationOdia: '୧୯୦୫ ମସିହା ଅକ୍ଟୋବର ୧୬ ତାରିଖରେ ଲର୍ଡ଼ କର୍ଜନ ବଙ୍ଗଭଙ୍ଗ କାର୍ଯ୍ୟକାରୀ କରିଥିଲେ, ଯାହା ବିରୋଧରେ ସ୍ୱଦେଶୀ ଆନ୍ଦୋଳନ ଆରମ୍ଭ ହୋଇଥିଲା।',
    explanationEng: 'Lord Curzon enacted the Partition of Bengal in 1905, sparking the Swadeshi and Boycott movement.',
    distractorsOdia: ['୧୯୦୬ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1906 CE)', '୧୯୧୧ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1911 CE)', '୧୯୧୯ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1919 CE)'],
    distractorsEng: ['1906 CE', '1911 CE', '1919 CE']
  },
  {
    keywords: ['ଦାଣ୍ଡି ଯାତ୍ରା', 'dandi march', 'ଆଇନ ଅମାନ୍ୟ ଆନ୍ଦୋଳନ', 'civil disobedience'],
    era: 'modern',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'Sabarmati to Dandi Salt Satyagraha Records (March–April 1930)',
    answerOdia: '୧୯୩୦ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1930 CE)',
    answerEng: '1930 CE',
    reverseQuestionOdia: 'ମହାତ୍ମା ଗାନ୍ଧୀଙ୍କ ନେତୃତ୍ୱରେ ଐତିହାସିକ ଦାଣ୍ଡି ଯାତ୍ରା (ଲବଣ ସତ୍ୟାଗ୍ରହ) କେବେ ଆରମ୍ଭ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which year did Mahatma Gandhi lead the Dandi March (Salt Satyagraha)?',
    explanationOdia: 'ମହାତ୍ମା ଗାନ୍ଧୀ ୧୯୩୦ ମସିହା ମାର୍ଚ୍ଚ ୧୨ ତାରିଖରେ ସାବରମତୀ ଆଶ୍ରମରୁ ଦାଣ୍ଡି ଯାତ୍ରା ଆରମ୍ଭ କରି ଏପ୍ରିଲ ୬ରେ ଲବଣ ଆଇନ ଭଙ୍ଗ କରିଥିଲେ।',
    explanationEng: 'Mahatma Gandhi launched the Dandi March on 12 March 1930 from Sabarmati Ashram to break the British salt law.',
    distractorsOdia: ['୧୯୨୦ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1920 CE)', '୧୯୨୮ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1928 CE)', '୧୯୪୨ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1942 CE)'],
    distractorsEng: ['1920 CE', '1928 CE', '1942 CE']
  },
  {
    keywords: ['ଭାରତ ଛାଡ଼ ଆନ୍ଦୋଳନ', 'quit india movement', 'ଭାରତ ଛାଡ଼'],
    era: 'modern',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'AICC Bombay Session Resolution (8 August 1942)',
    answerOdia: '୧୯୪୨ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1942 CE)',
    answerEng: '1942 CE',
    reverseQuestionOdia: 'ମହାତ୍ମା ଗାନ୍ଧୀଙ୍କ ଦ୍ୱାରା \'କର ବା ମର\' ଡାକରା ସହିତ ଭାରତ ଛାଡ଼ ଆନ୍ଦୋଳନ କେବେ ଆରମ୍ଭ ହୋଇଥିଲା?',
    reverseQuestionEng: 'In which year was the Quit India Movement launched?',
    explanationOdia: '୧୯୪୨ ମସିହା ଅଗଷ୍ଟ ୮ ତାରିଖରେ ବମ୍ବେ ଅଧିବେଶନରୁ ଭାରତ ଛାଡ଼ ଆନ୍ଦୋଳନ ଆରମ୍ଭ ହୋଇଥିଲା।',
    explanationEng: 'The Quit India Movement was launched on 8 August 1942 following the Bombay AICC resolution.',
    distractorsOdia: ['୧୯୩୦ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1930 CE)', '୧୯୪୦ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1940 CE)', '୧୯୪୬ ଖ୍ରୀଷ୍ଟାବ୍ଦ (1946 CE)'],
    distractorsEng: ['1930 CE', '1940 CE', '1946 CE']
  },
  {
    keywords: ['ସମ୍ବିଧାନ ପ୍ରଣୟନ କମିଟି', 'drafting committee', 'ଆମ୍ବେଦକର', 'ambedkar'],
    era: 'modern',
    role: 'person',
    category: 'person',
    evidenceSource: 'Constituent Assembly of India Resolution (29 August 1947)',
    answerOdia: 'ଡ. ବି.ଆର. ଆମ୍ବେଦକର (Dr. B.R. Ambedkar)',
    answerEng: 'Dr. B.R. Ambedkar',
    reverseQuestionOdia: 'ଭାରତୀୟ ସମ୍ବିଧାନର ଚିଠା କମିଟି (Drafting Committee)ର ଅଧ୍ୟକ୍ଷ କିଏ ଥିଲେ?',
    reverseQuestionEng: 'Who was the Chairman of the Drafting Committee of the Indian Constitution?',
    explanationOdia: 'ଡ. ଭୀମରାଓ ରାମଜୀ ଆମ୍ବେଦକର ୧୯୪୭ ଅଗଷ୍ଟ ୨୯ରେ ଗଠିତ ସମ୍ବିଧାନ ଚିଠା କମିଟିର ଅଧ୍ୟକ୍ଷ ଥିଲେ।',
    explanationEng: 'Dr. B.R. Ambedkar served as the Chairman of the Constituent Assembly\'s Drafting Committee formed in 1947.',
    distractorsOdia: ['ଡ. ରାଜେନ୍ଦ୍ର ପ୍ରସାଦ (Dr. Rajendra Prasad)', 'ଜବାହରଲାଲ ନେହରୁ (Jawaharlal Nehru)', 'ସର୍ଦ୍ଦାର ବଲ୍ଲଭଭାଇ ପଟେଲ'],
    distractorsEng: ['Dr. Rajendra Prasad', 'Jawaharlal Nehru', 'Sardar Vallabhbhai Patel']
  },
  // Odisha History
  {
    keywords: ['କୋଣାର୍କ ସୂର୍ଯ୍ୟ ମନ୍ଦିର', 'konark sun temple', 'ନରସିଂହଦେବ', 'narasimhadeva'],
    era: 'odisha',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Eastern Ganga Copper Plate Grants (Narasimhadeva I, 13th century CE)',
    answerOdia: 'ପ୍ରଥମ ଲାଙ୍ଗୁଳା ନରସିଂହଦେବ (Narasimhadeva I)',
    answerEng: 'Narasimhadeva I',
    reverseQuestionOdia: 'ବିଶ୍ୱପ୍ରସିଦ୍ଧ କୋଣାର୍କ ସୂର୍ଯ୍ୟ ମନ୍ଦିର କେଉଁ ଗଙ୍ଗ ବଂଶୀୟ ରାଜା ନିର୍ମାଣ କରିଥିଲେ?',
    reverseQuestionEng: 'Which Eastern Ganga ruler built the Konark Sun Temple?',
    explanationOdia: 'ପୂର୍ବ ଗଙ୍ଗ ବଂଶର ସମ୍ରାଟ ପ୍ରଥମ ନରସିଂହଦେବ ତ୍ରୟୋଦଶ ଶତାବ୍ଦୀରେ କୋଣାର୍କଠାରେ ବିଶ୍ୱପ୍ରସିଦ୍ଧ ସୂର୍ଯ୍ୟ ମନ୍ଦିର ନିର୍ମାଣ କରିଥିଲେ।',
    explanationEng: 'Eastern Ganga King Narasimhadeva I constructed the Konark Sun Temple in Odisha in the 13th century CE.',
    distractorsOdia: ['ଅନନ୍ତବର୍ମନ ଚୋଡ଼ଗଙ୍ଗଦେବ', 'କପିଳେନ୍ଦ୍ରଦେବ (Kapilendradeva)', 'ଯଯାତି କେଶରୀ (Yayati I)'],
    distractorsEng: ['Anantavarman Chodaganga Deva', 'Kapilendradeva', 'Yayati Keshari']
  },
  {
    keywords: ['ପୁରୀ ଶ୍ରୀଜଗନ୍ନାଥ ମନ୍ଦିର', 'jagannath temple puri', 'ଚୋଡ଼ଗଙ୍ଗଦେବ', 'chodaganga'],
    era: 'odisha',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Kornai & Nagari Copper Plate Inscriptions & Madala Panji',
    answerOdia: 'ଅନନ୍ତବର୍ମନ ଚୋଡ଼ଗଙ୍ଗଦେବ (Anantavarman Chodaganga Deva)',
    answerEng: 'Anantavarman Chodaganga Deva',
    reverseQuestionOdia: 'ପୁରୀ ଶ୍ରୀଜଗନ୍ନାଥ ମନ୍ଦିରର ବର୍ତ୍ତମାନର ଭବ୍ୟ ନିର୍ମାଣ କାର୍ଯ୍ୟ କେଉଁ ଗଙ୍ଗ ସମ୍ରାଟ ଆରମ୍ଭ କରିଥିଲେ?',
    reverseQuestionEng: 'Which ruler initiated the construction of the present Jagannath Temple at Puri?',
    explanationOdia: 'ପୂର୍ବ ଗଙ୍ଗ ବଂଶର ପ୍ରତିଷ୍ଠାତା ଅନନ୍ତବର୍ମନ ଚୋଡ଼ଗଙ୍ଗଦେବ ଦ୍ୱାଦଶ ଶତାବ୍ଦୀରେ ପୁରୀ ଶ୍ରୀଜଗନ୍ନାଥ ମନ୍ଦିରର ନିର୍ମାଣ କାର୍ଯ୍ୟ ଆରମ୍ଭ କରିଥିଲେ।',
    explanationEng: 'Anantavarman Chodaganga Deva of the Eastern Ganga dynasty began building the present Jagannath Temple in Puri.',
    distractorsOdia: ['ପ୍ରଥମ ନରସିଂହଦେବ', 'ଅନଙ୍ଗଭୀମଦେବ ତୃତୀୟ', 'କପିଳେନ୍ଦ୍ରଦେବ'],
    distractorsEng: ['Narasimhadeva I', 'Anangabhima Deva III', 'Kapilendradeva']
  },
  {
    keywords: ['ପାଇକ ବିଦ୍ରୋହ', 'paika rebellion', 'ବକ୍ସି ଜଗବନ୍ଧୁ', 'buxi jagabandhu'],
    era: 'odisha',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Khordha British Revenue & Military Despatches (1817)',
    answerOdia: 'ବକ୍ସି ଜଗବନ୍ଧୁ ବିଦ୍ୟାଧର (Buxi Jagabandhu)',
    answerEng: 'Buxi Jagabandhu',
    reverseQuestionOdia: '୧୮୧୭ ମସିହାର ଐତିହାସିକ ଖୋର୍ଦ୍ଧା \'ପାଇକ ବିଦ୍ରୋହ\'ର ନେତୃତ୍ୱ କିଏ ନେଇଥିଲେ?',
    reverseQuestionEng: 'Who led the historic Paika Rebellion of Khordha in 1817?',
    explanationOdia: 'ଖୋର୍ଦ୍ଧା ରାଜାଙ୍କ ସେନାପତି ବକ୍ସି ଜଗବନ୍ଧୁ ବିଦ୍ୟାଧର ଭ୍ରମରବର ରାୟ ୧୮୧୭ ମସିହାରେ ଇଂରେଜ ଶାସନ ବିରୁଦ୍ଧରେ ପାଇକ ବିଦ୍ରୋହର ନେତୃତ୍ୱ ନେଇଥିଲେ।',
    explanationEng: 'Buxi Jagabandhu Bidyadhar led the 1817 Paika Rebellion in Khordha, Odisha against British colonial policies.',
    distractorsOdia: ['ବୀର ସୁରେନ୍ଦ୍ର ସାଏ (Veer Surendra Sai)', 'ଜୟୀ ରାଜଗୁରୁ (Jayi Rajaguru)', 'ଚକରା ବିଷୋୟୀ (Chakara Bisoyi)'],
    distractorsEng: ['Veer Surendra Sai', 'Jayi Rajaguru', 'Chakara Bisoyi']
  },
  {
    keywords: ['ଉତ୍କଳ ସମ୍ମିଳନୀ', 'utkal sammilani', 'ମଧୁସୂଦନ ଦାସ', 'madhusudan das'],
    era: 'odisha',
    role: 'ruler',
    category: 'person',
    evidenceSource: 'Proceedings of the First Utkal Sammilani, Cuttack (Dec 1903)',
    answerOdia: 'ଉତ୍କଳ ଗୌରବ ମଧୁସୂଦନ ଦାସ (Madhusudan Das)',
    answerEng: 'Madhusudan Das',
    reverseQuestionOdia: '୧୯୦୩ ମସିହାରେ \'ଉତ୍କଳ ସମ୍ମିଳନୀ\' କିଏ ପ୍ରତିଷ୍ଠା କରିଥିଲେ?',
    reverseQuestionEng: 'Who founded the Utkal Sammilani in 1903 for the unification of Odisha?',
    explanationOdia: 'ଓଡ଼ିଆ ଭାଷାଭାଷୀ ଅଞ୍ଚଳର ଏକତ୍ରୀକରଣ ପାଇଁ ଉତ୍କଳ ଗୌରବ ମଧୁସୂଦନ ଦାସ ୧୯୦୩ ଡିସେମ୍ବରରେ କଟକରେ ଉତ୍କଳ ସମ୍ମିଳନୀ ପ୍ରତିଷ୍ଠା କରିଥିଲେ।',
    explanationEng: 'Utkal Gourab Madhusudan Das founded the Utkal Sammilani in 1903 to unite Odia-speaking tracts into a separate province.',
    distractorsOdia: ['ଉତ୍କଳମଣି ଗୋପବନ୍ଧୁ ଦାସ', 'ଫକୀର ମୋହନ ସେନାପତି', 'ମହାରାଜା କୃଷ୍ଣଚନ୍ଦ୍ର ଗଜପତି'],
    distractorsEng: ['Gopabandhu Das', 'Fakir Mohan Senapati', 'Maharaja Krushna Chandra Gajapati']
  },
  {
    keywords: ['ସ୍ୱତନ୍ତ୍ର ଓଡ଼ିଶା ପ୍ରଦେଶ', 'separate province of odisha', 'ଓଡ଼ିଶା ଦିବସ', 'utkal divas', '1 april 1936'],
    era: 'odisha',
    role: 'year_date',
    category: 'year',
    evidenceSource: 'Government of India (Constitution of Orissa) Order, 1936',
    answerOdia: '୧ ଏପ୍ରିଲ ୧୯୩୬ (1 April 1936)',
    answerEng: '1 April 1936',
    reverseQuestionOdia: 'ଭାଷାଭିତ୍ତିକ ସ୍ୱତନ୍ତ୍ର ଓଡ଼ିଶା ପ୍ରଦେଶ କେବେ ଗଠିତ ହୋଇଥିଲା?',
    reverseQuestionEng: 'When was Odisha formed as a separate linguistic province?',
    explanationOdia: '୧୯୩୬ ମସିହା ଏପ୍ରିଲ ୧ ତାରିଖରେ ଓଡ଼ିଶା ଭାରତର ପ୍ରଥମ ଭାଷାଭିତ୍ତିକ ସ୍ୱତନ୍ତ୍ର ପ୍ରଦେଶ ଭାବେ ଗଠିତ ହୋଇଥିଲା (ଉତ୍କଳ ଦିବସ)।',
    explanationEng: 'Odisha was formed as India\'s first linguistic province on 1 April 1936, celebrated annually as Utkal Divas.',
    distractorsOdia: ['୧୫ ଅଗଷ୍ଟ ୧୯୪୭ (15 August 1947)', '୧ ଜାନୁଆରୀ ୧୯୪୮ (1 January 1948)', '୧ ଏପ୍ରିଲ ୧୯୧୨ (1 April 1912)'],
    distractorsEng: ['15 August 1947', '1 January 1948', '1 April 1912']
  }
];

export const HISTORICAL_KNOWLEDGE_BASE = ANCIENT_HISTORY_KNOWLEDGE;

export type ConceptCategory =
  | 'script'
  | 'study_branch'
  | 'decipherer'
  | 'author'
  | 'traveller'
  | 'subject_ruler'
  | 'reigning_ruler'
  | 'ruler'
  | 'person'
  | 'year_date'
  | 'inscription'
  | 'book_source'
  | 'site_place'
  | 'city_capital'
  | 'dynasty'
  | 'language'
  | 'battle'
  | 'admin'
  | 'movement'
  | 'general';

/**
 * Classifies the true conceptual target of a question (what the question is ASKING for)
 * so scripts, people, dates, studies, books, and sites are NEVER mixed up.
 */
export function classifyQuestionConcept(questionText: string, answerText?: string): ConceptCategory {
  const q = (questionText || '').trim();
  const qLower = q.toLowerCase();
  const ans = (answerText || '').trim();
  const ansLower = ans.toLowerCase();

  // 1. Study / Discipline ("ଅଧ୍ୟୟନକୁ କଣ କୁହାଯାଏ", "study of ... called", "epigraphy", etc.)
  const asksStudyDefinition =
    /(?:ଅଧ୍ୟୟନ(?:କୁ)?|ବିଜ୍ଞାନ|ଶାସ୍ତ୍ର|study of|science of|branch of).*(?:କଣ|କୁହାଯାଏ|called|known as|____)/i.test(q) ||
    /(?:what is|what are).*(?:study|science) of/i.test(qLower) ||
    /^(?:epigraphy|numismatics|paleography|palaeography|archaeology)\b/i.test(ansLower) ||
    /(?:ତତ୍ତ୍ୱ|ଲିପିତତ୍ତ୍ୱ|ମୁଦ୍ରାତତ୍ତ୍ୱ|ଅଭିଲେଖ\s*ତତ୍ତ୍ୱ|ପ୍ରତ୍ନତତ୍ତ୍ୱ)/i.test(ans);
  if (asksStudyDefinition) return 'study_branch';

  // 2. Script ("କେଉଁ ଲିପିରେ", "which script", Brahmi / Kharoshthi / Aramaic / Greek / Devanagari)
  const asksScript =
    /(?:କେଉଁ|କୋଉ)\s*ଲିପି(?:ରେ)?|\bwhich\s+script\b|\bin\s+which\s+script\b|\bscripts?\s+used\b|ଲିପିରେ\s*(?:ଲିଖିତ|ଖୋଦିତ)/i.test(q) ||
    /\b(?:brahmi|kharoshthi|kharosthi|aramaic|devanagari|kalinga script|siddhamatrika)\b|^(?:ବ୍ରାହ୍ମୀ|ଖରୋଷ୍ଠୀ|ଗ୍ରୀକ୍|ଆରାମାଇକ୍|ଦେବନାଗରୀ)/i.test(ansLower);
  if (asksScript) return 'script';

  // 3. Language ("କେଉଁ ଭାଷାରେ", "which language")
  if (/(?:କେଉଁ|କୋଉ)\s*ଭାଷା(?:ରେ)?|\bwhich\s+language\b|\bin\s+which\s+language\b/i.test(q)) {
    return 'language';
  }

  // 4. Year / Date ("କେବେ", "କେଉଁ ବର୍ଷ", "in which year", "when", 3-4 digit BCE/CE answer)
  if (
    /କେବେ|କେଉଁ\s*(?:ବର୍ଷ|ମସିହା|ଶତାବ୍ଦୀ)|\bin\s+which\s+(?:year|century|period)\b|\bwhen\s+(?:did|was|were)\b/i.test(q) ||
    /^(?:c\.?\s*)?\d{2,4}\s*(?:bce|ce|bc|ad)?$|^(?:ଖ୍ରୀଷ୍ଟପୂର୍ବ|ଖ୍ରୀଷ୍ଟାବ୍ଦ)\s*[\d୦-୯]+/i.test(ans)
  ) {
    return 'year_date';
  }

  // 5. Role-aware Person Sub-Types BEFORE site/inscription/author checks
  // Reigning ruler during a traveller visit / literary event ("During whose reign did Fa-Hien visit India?")
  const asksReigningRuler =
    /(?:during\s+(?:whose|which\s+ruler'?s|the)\s+reign|under\s+(?:whose|which)\s+rule|କେଉଁ\s*(?:ସମ୍ରାଟ|ରାଜା|ଶାସକ)ଙ୍କ\s*(?:ରାଜତ୍ୱ|ସମୟରେ|କାଳରେ))/i.test(
      qLower
    ) &&
    !/(?:which\s+(?:chinese|foreign)\s+(?:buddhist\s+)?(?:traveller|traveler|pilgrim)|କେଉଁ\s*(?:ଚୀନା|ବିଦେଶୀ)\s*(?:ବୌଦ୍ଧ\s+)?ପରିବ୍ରାଜକ)/i.test(qLower);
  if (asksReigningRuler) return 'reigning_ruler';

  // Subject ruler ("Whose victories/achievements are described in Allahabad Prashasti?") vs Author ("Who composed...")
  const asksSubjectRuler =
    /(?:whose\s+(?:victories|conquests|achievements|campaigns|exploits|glory)|about\s+which\s+(?:ruler|king|emperor)|belongs\s+to\s+which\s+(?:ruler|king)|କାହାର\s+(?:ବିଜୟ|କୀର୍ତ୍ତି|ଶାସନ)|କେଉଁ\s*(?:ସମ୍ରାଟ|ରାଜା|ଶାସକ)ଙ୍କ\s*(?:ବିଜୟ|କୀର୍ତ୍ତି|ସମ୍ପର୍କିତ))/i.test(
      qLower
    );
  if (asksSubjectRuler) return 'subject_ruler';

  const asksDeciphererOrArchaeologist =
    /(?:ପାଠୋଦ୍ଧାର|ଆବିଷ୍କାର|ଖନନ|decipher|discover|excavat)/i.test(qLower) &&
    /(?:କିଏ|ବ୍ୟକ୍ତି|କାହା|ପ୍ରତ୍ନତତ୍ତ୍ୱବିତ୍|who|person|archaeologist|scholar|__+)/i.test(qLower);
  if (asksDeciphererOrArchaeologist) return 'decipherer';

  if (/\b(?:james prinsep|alexander cunningham|john marshall|dayaram sahni|r\.?\s*d\.?\s*banerji|s\.?\s*r\.?\s*rao|mortimer wheeler)\b|ଜେମ୍ସ\s*ପ୍ରିନ୍ସେପ୍|କନିଂହାମ|ଦୟାରାମ\s*ସାହାନୀ|ରାଖାଲଦାସ/i.test(ansLower)) {
    return 'decipherer';
  }

  const asksAuthor =
    /(?:ରଚୟିତା|ଲେଖକ|ରଚନା|ଲେଖିଥିଲେ|କବି|author|wrote|composed|written by)/i.test(qLower) &&
    /(?:କିଏ|କାହା|who|whom|poet|author|__+)/i.test(qLower);
  if (asksAuthor) return 'author';

  const asksTraveller =
    /(?:ପରିବ୍ରାଜକ|ଭ୍ରମଣ|ଯାତ୍ରୀ|traveller|traveler|pilgrim|visited india)/i.test(qLower) &&
    /(?:କିଏ|କେଉଁ|who|which|__+)/i.test(qLower);
  if (asksTraveller) return 'traveller';

  const asksPerson =
    /(?:କିଏ|ବ୍ୟକ୍ତି|ପ୍ରତିଷ୍ଠାତା|ସମ୍ରାଟ|ରାଜା|ଶାସକ|ମନ୍ତ୍ରୀ|ଅଧ୍ୟକ୍ଷ|ନେତୃତ୍ୱ|who|founder|ruler|king|emperor|chairman|leader|which\s+(?:ruler|king|emperor|person|minister))/i.test(qLower) &&
    !/(?:କେଉଁ\s*(?:ଶିଳାଲେଖ|ଅଭିଲେଖ|ଗ୍ରନ୍ଥ|ପୁସ୍ତକ|ସ୍ଥାନ|ସହର|ନଗରୀ|ବନ୍ଦର|ବର୍ଷ|ଲିପି|ବଂଶ|ଯୁଦ୍ଧ|ଆନ୍ଦୋଳନ|ବ୍ୟବସ୍ଥା|ପ୍ରଥା))/i.test(q);
  if (asksPerson) return 'ruler';

  // 6. City / Capital / Battles / Administration / Movements
  if (/ରାଜଧାନୀ|କେଉଁ\s*ସହର|\bcapital\b|\bwhich\s+city\b/i.test(qLower)) {
    return 'city_capital';
  }
  if (/କେଉଁ\s*ଯୁଦ୍ଧ|\bwhich\s+battle\b|\bfought\s+in\b/i.test(qLower)) {
    return 'battle';
  }
  if (/କେଉଁ\s*(?:ପ୍ରଶାସନ|ବ୍ୟବସ୍ଥା|ପ୍ରଥା|ବନ୍ଦୋବସ୍ତ)|\biqta\b|\bmansabdari\b|\bpermanent\s+settlement\b/i.test(qLower) && !/କିଏ|who/i.test(qLower)) {
    return 'admin';
  }
  if (/କେଉଁ\s*(?:ଆନ୍ଦୋଳନ|ବିଦ୍ରୋହ|ସତ୍ୟାଗ୍ରହ)|\bwhich\s+(?:movement|rebellion|satyagraha)\b/i.test(qLower)) {
    return 'movement';
  }

  // 7. Inscription ("କେଉଁ ଶିଳାଲେଖ", "which inscription/edict/pillar")
  if (/(?:କେଉଁ|କୋଉ)\s*(?:ଶିଳାଲେଖ|ଅଭିଲେଖ|ପ୍ରଶସ୍ତି)|\bwhich\s+(?:inscription|edict|pillar|prashasti)\b/i.test(qLower)) {
    return 'inscription';
  }

  // 8. Book / Chronicle / Literary Source
  if (/(?:କେଉଁ|କୋଉ)\s*(?:ଗ୍ରନ୍ଥ|ପୁସ୍ତକ|କାବ୍ୟ|ସାହିତ୍ୟ|ଉତ୍ସ)|\bwhich\s+(?:book|work|text|treatise|chronicle|literary\s+source)\b/i.test(qLower)) {
    return 'book_source';
  }

  // 9. Archaeological Site / Port / Place
  if (/(?:କେଉଁ|କୋଉ)\s*(?:ସ୍ଥାନ|ନଗରୀ|ବନ୍ଦର|ପୋତାଶ୍ରୟ|ଜିଲ୍ଲା|ରାଜ୍ୟ)|କେଉଁଠାରେ|\bwhich\s+(?:site|port|place|town)\b|\bwhere\b|\bdockyard\b/i.test(qLower)) {
    return 'site_place';
  }

  // 10. Dynasty
  if (/(?:କେଉଁ|କୋଉ)\s*(?:ବଂଶ|ରାଜବଂଶ)|\bwhich\s+dynasty\b/i.test(qLower)) {
    return 'dynasty';
  }

  // Fallback answer-shape inspection
  if (/\b(?:inscription|prashasti|edict)\b|ଶିଳାଲେଖ|ଅଭିଲେଖ/i.test(ansLower)) return 'inscription';
  if (/\b(?:arthashastra|indica|rajatarangini|harshacharita|ramacharita|madala panji)\b/i.test(ansLower)) return 'book_source';
  if (/\b(?:harappa|mohenjo|lothal|kalibangan|dholavira)\b/i.test(ansLower)) return 'site_place';
  if (/\b(?:delhi|new delhi|mumbai|kolkata|chennai|pataliputra)\b/i.test(ansLower)) return 'city_capital';

  return 'general';
}

function areConceptsCompatible(
  qConcept: ConceptCategory,
  entryCat?: HistoryKnowledgeEntry['category'],
  entryRole?: ConceptCategory
): boolean {
  if (entryRole) {
    if (qConcept === entryRole) return true;
    const personRoles: ConceptCategory[] = ['subject_ruler', 'reigning_ruler', 'ruler', 'author', 'traveller', 'decipherer', 'person'];
    // Role-strict locks: NEVER conflate author with subject_ruler or traveller with reigning_ruler!
    if (
      (qConcept === 'subject_ruler' && (entryRole === 'author' || entryRole === 'traveller')) ||
      (qConcept === 'author' && (entryRole === 'subject_ruler' || entryRole === 'reigning_ruler')) ||
      (qConcept === 'reigning_ruler' && entryRole === 'traveller') ||
      (qConcept === 'traveller' && (entryRole === 'reigning_ruler' || entryRole === 'subject_ruler')) ||
      (qConcept === 'language' && entryRole === 'script') ||
      (qConcept === 'script' && entryRole === 'language')
    ) {
      return false;
    }
    if (personRoles.includes(qConcept) && personRoles.includes(entryRole)) {
      if (entryRole === 'author' || entryRole === 'subject_ruler' || entryRole === 'reigning_ruler' || entryRole === 'traveller') {
        return qConcept === entryRole || qConcept === 'person' || (qConcept === 'ruler' && (entryRole === 'subject_ruler' || entryRole === 'reigning_ruler'));
      }
      return true;
    }
    if (qConcept !== 'general') return qConcept === entryRole;
  }
  if (!entryCat || entryCat === 'general') return qConcept === 'general' || qConcept === 'script' || qConcept === 'language';
  if (qConcept === 'study_branch') return entryCat === 'study';
  if (entryCat === 'study') return false;
  if (qConcept === 'script') return false; // Non-general entries (rulers/places/sources) never answer a script question
  if (qConcept === 'language') return false;
  if (qConcept === 'year_date') return entryCat === 'year';
  if (entryCat === 'year') return false;
  if (qConcept === 'city_capital') return entryCat === 'city';
  if (qConcept === 'site_place') return entryCat === 'place' || entryCat === 'city';
  if (
    qConcept === 'decipherer' ||
    qConcept === 'author' ||
    qConcept === 'traveller' ||
    qConcept === 'subject_ruler' ||
    qConcept === 'reigning_ruler' ||
    qConcept === 'ruler' ||
    qConcept === 'person'
  ) {
    return entryCat === 'person';
  }
  if (qConcept === 'inscription' || qConcept === 'book_source') {
    return entryCat === 'source';
  }
  return true;
}

function normalizeOdiaPhonetic(s: string): string {
  return (s || '')
    .toLowerCase()
    .replace(/[\u200c\u200d\uFEFF]/g, '')
    .replace(/ଲ୍ଲ/g, 'ଲ')
    .replace(/ହ୍ଲ/g, 'ଲ')
    .replace(/ତ୍ତ/g, 'ତ')
    .replace(/ଦ୍ଦ/g, 'ଦ')
    .replace(/ୀ/g, 'ି')
    .replace(/ୂ/g, 'ୁ')
    .replace(/\s+/g, ' ')
    .trim();
}

function answerMatchesEntry(ansText: string, entry: HistoryKnowledgeEntry): boolean {
  const cleanAns = normalizeOdiaPhonetic(ansText.replace(/[\(\)\.\,।]/g, ' '));
  if (!cleanAns) return false;
  const targets = normalizeOdiaPhonetic([entry.answerEng, entry.answerOdia].join(' '));
  if (targets.includes(cleanAns)) return true;
  const tokens = cleanAns.split(/\s+/).filter((t) => t.length >= 4);
  return tokens.length > 0 && tokens.some((tok) => targets.includes(tok));
}

function findVerifiedKnowledgeMatch(
  questionText: string,
  ansText: string,
  qConcept: ConceptCategory,
  userHasAnswer: boolean
): HistoryKnowledgeEntry | undefined {
  const qNorm = normalizeOdiaPhonetic(questionText);
  const ansNorm = normalizeOdiaPhonetic(ansText);
  const candidates: { entry: HistoryKnowledgeEntry; score: number }[] = [];

  for (const entry of ANCIENT_HISTORY_KNOWLEDGE) {
    // 1. Strict concept compatibility lock (study entry NEVER hijacks a decipherer/person/script question!)
    if (!areConceptsCompatible(qConcept, entry.category, entry.role)) continue;

    // 2. If teacher already supplied an answer, ONLY accept an entry whose answer ACTUALLY matches theirs!
    if (userHasAnswer && !answerMatchesEntry(ansText, entry)) continue;

    let hitCount = 0;
    let bestKwLen = 0;
    for (const kw of entry.keywords) {
      const kwNorm = normalizeOdiaPhonetic(kw);
      if (qNorm.includes(kwNorm) || (!userHasAnswer && ansNorm.includes(kwNorm))) {
        hitCount++;
        if (kwNorm.length > bestKwLen) bestKwLen = kwNorm.length;
      }
    }

    if (hitCount > 0 && bestKwLen >= 3) {
      const roleBonus = entry.role && entry.role === qConcept ? 20 : 0;
      candidates.push({ entry, score: bestKwLen + hitCount * 4 + roleBonus });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.entry;
}

function findStrongQuestionKnowledgeMatch(
  questionText: string,
  qConcept: ConceptCategory
): { entry: HistoryKnowledgeEntry; score: number } | undefined {
  const qNorm = normalizeOdiaPhonetic(questionText);
  if (!qNorm || qConcept === 'general') return undefined;
  const candidates: { entry: HistoryKnowledgeEntry; score: number }[] = [];

  for (const entry of ANCIENT_HISTORY_KNOWLEDGE) {
    if (!areConceptsCompatible(qConcept, entry.category, entry.role)) continue;
    let hitCount = 0;
    let bestKwLen = 0;
    for (const kw of entry.keywords) {
      const kwNorm = normalizeOdiaPhonetic(kw);
      if (qNorm.includes(kwNorm)) {
        hitCount++;
        if (kwNorm.length > bestKwLen) bestKwLen = kwNorm.length;
      }
    }
    if (hitCount > 0 && bestKwLen >= 5) {
      const roleBonus = entry.role && entry.role === qConcept ? 25 : 0;
      candidates.push({ entry, score: bestKwLen + hitCount * 5 + roleBonus });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0];
  return top && top.score >= 12 ? top : undefined;
}

interface FactualSentenceAnalysis {
  subject: string;
  predicate: string;
  verb: string;
  interrogativeQuestion: string;
  blankQuestion: string;
  trueStatement: string;
  falseStatement: string;
  answer: string;
  explanation: string;
  category: 'city' | 'person' | 'year' | 'study' | 'place' | 'source' | 'general';
}

function analyzeFactualSentence(rawText: string, isEng: boolean): FactualSentenceAnalysis | null {
  const clean = rawText.replace(/\.$/, '').replace(/।$/, '').trim();
  if (!clean || clean.includes('?') || clean.includes('？') || /_{2,}|\.{3,}/.test(clean)) {
    return null;
  }

  // English Pattern A (Specific Passive): "<Subject> <was|were|is> <verb> <by|in|at> <Agent/Target>" e.g. "Allahabad Prashasti was composed by Harisena."
  const passiveMatch = clean.match(
    /^(.+?)\s+(was|were|is)\s+(composed|written|authored|founded|built|discovered|deciphered|fought|started|established)\s+(by|in|at)\s+(.+)$/i
  );
  if (passiveMatch) {
    const subj = passiveMatch[1].trim();
    const aux = passiveMatch[2].trim();
    const verb = passiveMatch[3].trim();
    const prep = passiveMatch[4].trim();
    const target = passiveMatch[5].trim();
    const prepLower = prep.toLowerCase();
    const isPersonAgent = prepLower === 'by';
    const qWord = isPersonAgent ? 'Who' : /^\d{3,4}/.test(target) ? 'In which year' : 'Where';
    return {
      subject: subj,
      predicate: `${aux} ${verb} ${prep} ${target}`,
      verb: `${aux} ${verb}`,
      interrogativeQuestion:
        isPersonAgent
          ? `Who ${verb} ${subj}?`
          : `${qWord} ${aux} ${subj} ${verb}?`,
      blankQuestion: `${subj} ${aux} ${verb} ${prep} ________.`,
      trueStatement: `${clean}.`,
      falseStatement: `${subj} ${aux} not ${verb} ${prep} ${target}.`,
      answer: target,
      explanation: `${clean}.`,
      category: isPersonAgent ? 'person' : /^\d{3,4}/.test(target) ? 'year' : 'place'
    };
  }

  // English Pattern B: "<Subject> <is|was|are|were> <Predicate>" e.g. "Delhi is the capital of India"
  const isWasMatch = clean.match(/^(.+?)\s+(is|was|are|were)\s+(.+)$/i);
  if (isWasMatch) {
    const subj = isWasMatch[1].trim();
    const verb = isWasMatch[2].trim();
    const pred = isWasMatch[3].trim();
    const predLower = pred.toLowerCase();

    // Determine whether the key fact/answer is subj ("Delhi is the capital of India") or pred ("The capital of India is Delhi")
    const isSubjLeadDef =
      /^(?:the\s+|a\s+|an\s+)/i.test(pred) ||
      subj.split(/\s+/).length <= 3;

    const answer = isSubjLeadDef ? subj : pred;
    const blankQuestion = isSubjLeadDef
      ? `__________ ${verb} ${pred}.`
      : `${subj} ${verb} __________.`;

    let qWord = 'What';
    if (predLower.includes('capital') || predLower.includes('city')) qWord = 'Which city';
    else if (predLower.includes('author') || predLower.includes('founder') || predLower.includes('king') || predLower.includes('emperor') || predLower.includes('ruler')) qWord = 'Who';
    else if (predLower.includes('year') || /^\d{3,4}/.test(answer)) qWord = 'In which year';
    else if (predLower.includes('place') || predLower.includes('state') || predLower.includes('country') || predLower.includes('river')) qWord = 'Which';

    const category: FactualSentenceAnalysis['category'] =
      predLower.includes('capital') || predLower.includes('city')
        ? 'city'
        : qWord === 'Who'
        ? 'person'
        : qWord === 'In which year'
        ? 'year'
        : predLower.includes('study')
        ? 'study'
        : 'general';

    const interrogativeQuestion = isSubjLeadDef
      ? `${qWord} ${verb} ${pred}?`
      : `What ${verb} ${subj}?`;

    const explanation =
      subj.toLowerCase() === 'delhi' && predLower.includes('capital of india')
        ? 'New Delhi is the capital of India.'
        : `${clean}.`;

    const falseStatement =
      category === 'city' && subj.toLowerCase().includes('delhi')
        ? `Mumbai ${verb} ${pred}.`
        : `${clean} (not historically accurate — verify alternate fact).`;

    return {
      subject: subj,
      predicate: pred,
      verb,
      interrogativeQuestion,
      blankQuestion,
      trueStatement: `${clean}.`,
      falseStatement,
      answer,
      explanation,
      category
    };
  }

  // English Pattern C: "<Subject> <founded|wrote|authored|composed|discovered|fought|built|established> <Object>"
  const actionMatch = clean.match(/^(.+?)\s+(founded|wrote|authored|composed|discovered|fought|built|established|introduced|started)\s+(.+)$/i);
  if (actionMatch) {
    const subj = actionMatch[1].trim();
    const verb = actionMatch[2].trim();
    const obj = actionMatch[3].trim();
    return {
      subject: subj,
      predicate: `${verb} ${obj}`,
      verb,
      interrogativeQuestion: `Who ${verb} ${obj}?`,
      blankQuestion: `__________ ${verb} ${obj}.`,
      trueStatement: `${clean}.`,
      falseStatement: `${subj} did not ${verb} ${obj}.`,
      answer: subj,
      explanation: `${clean}.`,
      category: 'person'
    };
  }

  // Odia declarative fact: handles descriptors (ରଚୟିତା, ପ୍ରତିଷ୍ଠାତା, ରାଜଧାନୀ...) and full Odia verbs
  const odiaActionMatch = clean.match(
    /^(.+?)\s+(ରଚନା କରିଥିଲେ|ପ୍ରତିଷ୍ଠା କରିଥିଲେ|ଆବିଷ୍କାର କରିଥିଲେ|ଲଢ଼ିଥିଲେ|ପାଠୋଦ୍ଧାର କରିଥିଲେ|ଗ୍ରହଣ କରିଥିଲେ|ନିର୍ମାଣ କରିଥିଲେ|ସ୍ଥାପନ କରିଥିଲେ|ପ୍ରଚାର କରିଥିଲେ|ଆରମ୍ଭ କରିଥିଲେ|ପ୍ରଣୟନ କରିଥିଲେ|ସଂଘଟିତ ହୋଇଥିଲା|ହୋଇଥିଲା|କୁହାଯାଏ|ରଚିତ|ପ୍ରସିଦ୍ଧ|ଅବସ୍ଥିତ|ଅଟନ୍ତି|ଅଟେ|ଥିଲେ)$/
  );
  if (odiaActionMatch) {
    const body = odiaActionMatch[1].trim();
    const verb = odiaActionMatch[2].trim();

    // Check if body ends with a clear descriptor headword + answer (supports multi-word answers like "ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ")
    const descriptorMatch = body.match(
      /^(.+?\s+(?:ରଚୟିତା|ଲେଖକ|ପ୍ରତିଷ୍ଠାତା|ରାଜଧାନୀ|ସମ୍ରାଟ|ରାଜା|ଶାସକ|ନାମ|ଲିପି|ବର୍ଷ|ସ୍ଥାନ|ଗୁରୁ|ମନ୍ତ୍ରୀ|ପରିବ୍ରାଜକ|ଆବିଷ୍କାରକ))\s+(.+)$/
    );

    if (descriptorMatch) {
      const prefix = descriptorMatch[1].trim();
      const keyAns = descriptorMatch[2].trim();
      const asksWho = /(?:ରଚୟିତା|ଲେଖକ|ପ୍ରତିଷ୍ଠାତା|ସମ୍ରାଟ|ରାଜା|ଶାସକ|ଗୁରୁ|ମନ୍ତ୍ରୀ|ପରିବ୍ରାଜକ|ଆବିଷ୍କାରକ)$/.test(prefix);
      return {
        subject: body,
        predicate: verb,
        verb,
        interrogativeQuestion: isEng ? `Explain: ${clean}` : `${prefix} ${asksWho ? 'କିଏ' : 'କଣ'} ${verb}?`,
        blankQuestion: `${prefix} ________ ${verb}।`,
        trueStatement: `${clean}।`,
        falseStatement: `${clean} ନୁହେଁ।`,
        answer: keyAns,
        explanation: `${clean}।`,
        category: asksWho ? 'person' : prefix.includes('ରାଜଧାନୀ') ? 'city' : prefix.includes('ବର୍ଷ') ? 'year' : 'general'
      };
    }

    const tokens = body.split(/\s+/);
    if (tokens.length >= 2) {
      const lastTok = tokens[tokens.length - 1];
      const prefix = tokens.slice(0, -1).join(' ');
      // Handle postposition "ରେ" on years/places like "୨୬୧ ଖ୍ରୀଷ୍ଟପୂର୍ବରେ ହୋଇଥିଲା" or "ଭୁବନେଶ୍ୱରରେ ଅବସ୍ଥିତ"
      const postPosMatch = lastTok.match(/^(.+?)ରେ$/);
      const cleanAns = postPosMatch ? postPosMatch[1] : lastTok;
      const blankSlot = postPosMatch ? '________ରେ' : '________';
      return {
        subject: body,
        predicate: verb,
        verb,
        interrogativeQuestion: isEng ? `Explain: ${clean}` : `${prefix} କେଉଁଟି / କିଏ ${verb}?`,
        blankQuestion: `${prefix} ${blankSlot} ${verb}।`,
        trueStatement: `${clean}।`,
        falseStatement: `${clean} ନୁହେଁ।`,
        answer: cleanAns,
        explanation: `${clean}।`,
        category: /^\d+|[\u0B66-\u0B6F]+/.test(cleanAns) ? 'year' : 'general'
      };
    }
  }

  return null;
}

/**
 * Extracts the exact missing answer from sourceText when a Fill in the Blanks question was created from it.
 * Ensures correctAnswer is NEVER left empty when sourceText actually contains the answer!
 */
export function extractBlankAnswerFromSource(blankQuestion: string, sourceText?: string): string {
  if (!blankQuestion || !sourceText) return '';
  if (!/_{2,}|\.{3,}/.test(blankQuestion) || /_{2,}|\.{3,}/.test(sourceText)) return '';

  const parts = blankQuestion.split(/_{2,}|\.{3,}/);
  if (parts.length !== 2) return '';

  const stripNum = (s: string) =>
    s
      .replace(/^(?:(?:Q(?:uestion)?\s*[\d୦-୯]{1,3}[\.\:\-\)]?)|(?:[\d୦-୯]{1,3}[\.\)\-])|(?:[-*•]))\s*/i, '')
      .trim();

  const prefix = stripNum(parts[0]).replace(/^[\s"'`]+/, '').trim();
  const suffix = parts[1].replace(/[।.?!\s"'`]+$/, '').trim();
  const cleanSrc = stripNum(sourceText).replace(/[।.?!\s]+$/, '').trim();

  if (!prefix && !suffix) return '';

  const srcLower = cleanSrc.toLowerCase();
  const preLower = prefix.toLowerCase();
  const sufLower = suffix.toLowerCase();

  let startIdx = 0;
  if (preLower.length > 0) {
    const foundPre = srcLower.indexOf(preLower);
    if (foundPre !== -1) {
      startIdx = foundPre + prefix.length;
    } else {
      return '';
    }
  }

  let endIdx = cleanSrc.length;
  if (sufLower.length > 0) {
    const foundSuf = srcLower.indexOf(sufLower, startIdx);
    if (foundSuf !== -1) {
      endIdx = foundSuf;
    } else {
      return '';
    }
  }

  const candidate = cleanSrc.slice(startIdx, endIdx).replace(/^[\s:,\-–—]+|[\s:,\-–—]+$/g, '').trim();
  if (candidate.length >= 1 && candidate.length <= 80 && !isPlaceholderOrMissingAnswer(candidate)) {
    return candidate;
  }
  return '';
}

function stripParenNorm(s: string): string {
  return s
    .replace(/\([^)]*\)/g, '')
    .replace(/[।.,;:!?'"\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function getCategoryDistractors(
  concept: ConceptCategory,
  correctAns: string,
  isEng: boolean
): string[] {
  const ansHasOdiaOnly = Boolean(correctAns && !/[a-zA-Z]/.test(correctAns) && /[\u0B00-\u0B7F]/.test(correctAns));
  const usePlainOdia = ansHasOdiaOnly && !isEng;

  switch (concept) {
    case 'script':
      if (usePlainOdia) {
        return ['ବ୍ରାହ୍ମୀ', 'ଖରୋଷ୍ଠୀ', 'ଗ୍ରୀକ୍', 'ଆରାମାଇକ୍', 'ଦେବନାଗରୀ', 'ପାଲି'];
      }
      return isEng
        ? ['Brahmi', 'Kharoshthi', 'Greek', 'Aramaic', 'Devanagari']
        : ['ବ୍ରାହ୍ମୀ (Brahmi)', 'ଖରୋଷ୍ଠୀ (Kharoshthi)', 'ଗ୍ରୀକ୍ (Greek)', 'ଆରାମାଇକ୍ (Aramaic)', 'ଦେବନାଗରୀ (Devanagari)'];

    case 'language':
      if (usePlainOdia) {
        return ['ପ୍ରାକୃତ', 'ପାଲି', 'ସଂସ୍କୃତ', 'ଅର୍ଦ୍ଧମାଗଧୀ', 'ତାମିଲ'];
      }
      return isEng
        ? ['Prakrit', 'Pali', 'Sanskrit', 'Ardhamagadhi', 'Tamil']
        : ['ପ୍ରାକୃତ (Prakrit)', 'ପାଲି (Pali)', 'ସଂସ୍କୃତ (Sanskrit)', 'ତାମିଲ (Tamil)'];

    case 'study_branch':
      if (usePlainOdia) {
        return ['ଅଭିଲେଖ ତତ୍ତ୍ୱ', 'ମୁଦ୍ରାତତ୍ତ୍ୱ', 'ଲିପିତତ୍ତ୍ୱ', 'ପ୍ରତ୍ନତତ୍ତ୍ୱ', 'ମାନବତତ୍ତ୍ୱ'];
      }
      return isEng
        ? ['Epigraphy', 'Numismatics', 'Paleography', 'Archaeology', 'Anthropology']
        : ['ଅଭିଲେଖ ତତ୍ତ୍ୱ (Epigraphy)', 'ମୁଦ୍ରାତତ୍ତ୍ୱ (Numismatics)', 'ଲିପିତତ୍ତ୍ୱ (Paleography)', 'ପ୍ରତ୍ନତତ୍ତ୍ୱ (Archaeology)'];

    case 'decipherer':
      if (usePlainOdia) {
        return ['ଜେମ୍ସ ପ୍ରିନ୍ସେପ୍', 'ଆଲେକଜାଣ୍ଡାର କନିଂହାମ', 'ଜନ୍ ମାର୍ଶାଲ', 'ଦୟାରାମ ସାହାନୀ', 'ରାଖାଲଦାସ ବାନାର୍ଜୀ'];
      }
      return isEng
        ? ['James Prinsep', 'Alexander Cunningham', 'John Marshall', 'Dayaram Sahni', 'R.D. Banerji', 'S.R. Rao']
        : ['ଜେମ୍ସ ପ୍ରିନ୍ସେପ୍ (James Prinsep)', 'ଆଲେକଜାଣ୍ଡାର କନିଂହାମ (Alexander Cunningham)', 'ଜନ୍ ମାର୍ଶାଲ (John Marshall)', 'ଦୟାରାମ ସାହାନୀ (Dayaram Sahni)', 'ରାଖାଲଦାସ ବାନାର୍ଜୀ (R.D. Banerji)'];

    case 'author':
      if (usePlainOdia) {
        return ['କୌଟିଲ୍ୟ', 'ବାଣଭଟ୍ଟ', 'ହରିଷେଣ', 'କଲ୍ହଣ', 'ସନ୍ଧ୍ୟାକର ନନ୍ଦୀ', 'କାଳିଦାସ'];
      }
      return isEng
        ? ['Kautilya', 'Banabhatta', 'Harisena', 'Kalhana', 'Sandhyakar Nandi', 'Vishakhadatta']
        : ['କୌଟିଲ୍ୟ (Kautilya)', 'ବାଣଭଟ୍ଟ (Banabhatta)', 'ହରିଷେଣ (Harisena)', 'କଲ୍ହଣ (Kalhana)', 'ସନ୍ଧ୍ୟାକର ନନ୍ଦୀ (Sandhyakar Nandi)'];

    case 'traveller':
      if (usePlainOdia) {
        return ['ମେଗାସ୍ଥିନିସ', 'ଫାହିୟାନ', 'ହ୍ୟୁଏନସାଂ', 'ଇତ୍‌ସିଙ୍ଗ', 'ଅଲବେରୁନୀ'];
      }
      return isEng
        ? ['Megasthenes', 'Fa-Hien', 'Hiuen Tsang', 'I-Tsing', 'Al-Biruni']
        : ['ମେଗାସ୍ଥିନିସ (Megasthenes)', 'ଫାହିୟାନ (Fa-Hien)', 'ହ୍ୟୁଏନସାଂ (Hiuen Tsang)', 'ଅଲବେରୁନୀ (Al-Biruni)'];

    case 'subject_ruler':
    case 'reigning_ruler':
    case 'ruler':
    case 'person':
      if (usePlainOdia) {
        return ['ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ', 'ବିନ୍ଦୁସାର', 'ଅଶୋକ', 'ସମୁଦ୍ରଗୁପ୍ତ', 'ଖାରବେଳ', 'ହର୍ଷବର୍ଦ୍ଧନ'];
      }
      return isEng
        ? ['Chandragupta Maurya', 'Bindusara', 'Ashoka', 'Samudragupta', 'King Kharavela', 'Harshavardhana']
        : ['ଚନ୍ଦ୍ରଗୁପ୍ତ ମୌର୍ଯ୍ୟ (Chandragupta Maurya)', 'ବିନ୍ଦୁସାର (Bindusara)', 'ଅଶୋକ (Ashoka)', 'ସମୁଦ୍ରଗୁପ୍ତ (Samudragupta)', 'ଖାରବେଳ (Kharavela)'];

    case 'battle':
      return isEng
        ? ['Battle of Plassey', 'Battle of Buxar', 'First Battle of Panipat', 'First Battle of Tarain', 'Kalinga War']
        : ['ପଲାଶୀ ଯୁଦ୍ଧ', 'ବକ୍ସର ଯୁଦ୍ଧ', 'ପାନିପଥର ପ୍ରଥମ ଯୁଦ୍ଧ', 'ତରାଇନର ପ୍ରଥମ ଯୁଦ୍ଧ', 'କଳିଙ୍ଗ ଯୁଦ୍ଧ'];

    case 'admin':
      return isEng
        ? ['Iqta System', 'Mansabdari System', 'Permanent Settlement', 'Ryotwari System', 'Mahalwari System']
        : ['ଇକତା ବ୍ୟବସ୍ଥା', 'ମନସବଦାରୀ ପ୍ରଥା', 'ଚିରସ୍ଥାୟୀ ବନ୍ଦୋବସ୍ତ', 'ରୟତୱାରୀ ବ୍ୟବସ୍ଥା'];

    case 'movement':
      return isEng
        ? ['Non-Cooperation Movement', 'Civil Disobedience Movement', 'Quit India Movement', 'Swadeshi Movement', 'Paika Rebellion']
        : ['ଅସହଯୋଗ ଆନ୍ଦୋଳନ', 'ଆଇନ ଅମାନ୍ୟ ଆନ୍ଦୋଳନ', 'ଭାରତ ଛାଡ଼ ଆନ୍ଦୋଳନ', 'ସ୍ୱଦେଶୀ ଆନ୍ଦୋଳନ', 'ପାଇକ ବିଦ୍ରୋହ'];

    case 'year_date': {
      const yearMatch = correctAns.match(/\d{3,4}/);
      const isOdiaYear = /[\u0B66-\u0B6F]|ଖ୍ରୀଷ୍ଟ/.test(correctAns);
      if (yearMatch && !isOdiaYear) {
        const y = Number(yearMatch[0]);
        const era = /bce|bc/i.test(correctAns) ? 'BCE' : /ce|ad/i.test(correctAns) ? 'CE' : '';
        const offsets = [-30, 12, 45];
        const generated = offsets.map((off) => `${Math.max(1, y + off)}${era ? ' ' + era : ''}`);
        return [...generated, '321 BCE', '261 BCE', '1837 CE', '1921 CE'];
      }
      return isOdiaYear
        ? ['ଖ୍ରୀଷ୍ଟପୂର୍ବ ୩୨୧', 'ଖ୍ରୀଷ୍ଟପୂର୍ବ ୨୬୧', 'ଖ୍ରୀଷ୍ଟପୂର୍ବ ୧୮୫', 'ଖ୍ରୀଷ୍ଟାବ୍ଦ ୧୮୩୭', 'ଖ୍ରୀଷ୍ଟାବ୍ଦ ୧୯୨୧']
        : ['321 BCE', '261 BCE', '185 BCE', '320 CE', '1837 CE', '1921 CE'];
    }

    case 'city_capital':
      if (usePlainOdia) {
        return ['ନୂଆଦିଲ୍ଲୀ', 'ମୁମ୍ବାଇ', 'କୋଲକାତା', 'ଚେନ୍ନାଇ', 'ପାଟଳିପୁତ୍ର', 'ତୋଷାଳି'];
      }
      return isEng
        ? ['New Delhi', 'Mumbai', 'Kolkata', 'Chennai', 'Bengaluru', 'Pataliputra']
        : ['ନୂଆଦିଲ୍ଲୀ (New Delhi)', 'ମୁମ୍ବାଇ (Mumbai)', 'କୋଲକାତା (Kolkata)', 'ଚେନ୍ନାଇ (Chennai)'];

    case 'site_place':
      if (usePlainOdia) {
        return ['ହରପ୍ପା', 'ମୋହେଞ୍ଜୋଦାରୋ', 'ଲୋଥାଲ', 'କାଲିବଙ୍ଗାନ', 'ଧୋଳାଭୀରା', 'ଶିଶୁପାଳଗଡ଼'];
      }
      return isEng
        ? ['Harappa', 'Mohenjo-daro', 'Lothal', 'Kalibangan', 'Dholavira', 'Rakhigarhi']
        : ['ହରପ୍ପା (Harappa)', 'ମୋହେଞ୍ଜୋଦାରୋ (Mohenjo-daro)', 'ଲୋଥାଲ (Lothal)', 'କାଲିବଙ୍ଗାନ (Kalibangan)'];

    case 'inscription':
      if (usePlainOdia) {
        return ['ହାତୀଗୁମ୍ଫା ଶିଳାଲେଖ', 'ପ୍ରୟାଗ ପ୍ରଶସ୍ତି', 'ଐହୋଲ ଶିଳାଲେଖ', 'ଜୁନାଗଡ଼ ଶିଳାଲେଖ', 'ଧଉଳି ଶିଳାଲେଖ'];
      }
      return isEng
        ? ['Hathigumpha Inscription', 'Prayag Prashasti', 'Aihole Inscription', 'Junagadh Inscription', 'Dhauli Rock Edict']
        : ['ହାତୀଗୁମ୍ଫା ଶିଳାଲେଖ', 'ପ୍ରୟାଗ ପ୍ରଶସ୍ତି', 'ଐହୋଲ ଶିଳାଲେଖ', 'ଜୁନାଗଡ଼ ଶିଳାଲେଖ'];

    case 'book_source':
      if (usePlainOdia) {
        return ['ଅର୍ଥଶାସ୍ତ୍ର', 'ଇଣ୍ଡିକା', 'ହର୍ଷଚରିତ', 'ରାଜତରଙ୍ଗିଣୀ', 'ରାମଚରିତ', 'ମାଦଳା ପାଞ୍ଜି'];
      }
      return isEng
        ? ['Arthashastra', 'Indica', 'Harshacharita', 'Rajatarangini', 'Ramacharita', 'Madala Panji']
        : ['ଅର୍ଥଶାସ୍ତ୍ର (Arthashastra)', 'ଇଣ୍ଡିକା (Indica)', 'ହର୍ଷଚରିତ (Harshacharita)', 'ରାଜତରଙ୍ଗିଣୀ (Rajatarangini)', 'ମାଦଳା ପାଞ୍ଜି (Madala Panji)'];

    case 'dynasty':
      return isEng
        ? ['Maurya Dynasty', 'Gupta Dynasty', 'Shunga Dynasty', 'Kushana Dynasty', 'Satavahana Dynasty']
        : ['ମୌର୍ଯ୍ୟ ବଂଶ', 'ଗୁପ୍ତ ବଂଶ', 'ଶୁଙ୍ଗ ବଂଶ', 'କୁଶାଣ ବଂଶ', 'ସାତବାହନ ବଂଶ'];

    default:
      return isEng
        ? ['Epigraphy', 'Numismatics', 'Archaeology', 'Arthashastra', 'Indica', 'Lothal']
        : [
            'ଅଭିଲେଖ ତତ୍ତ୍ୱ (Epigraphy)',
            'ମୁଦ୍ରାତତ୍ତ୍ୱ (Numismatics)',
            'ପ୍ରତ୍ନତତ୍ତ୍ୱ (Archaeology)',
            'ଲୋଥାଲ (Lothal)',
            'ଅର୍ଥଶାସ୍ତ୍ର (Arthashastra)',
            'ଇଣ୍ଡିକା (Indica)'
          ];
  }
}

function buildSmartMcqOptions(
  correctAns: string,
  questionText: string,
  allQuestions: Question[],
  matched: HistoryKnowledgeEntry | undefined,
  qConcept: ConceptCategory,
  isEng: boolean
): string[] {
  const pool: string[] = [];

  // 1. Only use matched distractors if matched actually agrees with the classified concept
  if (matched && areConceptsCompatible(qConcept, matched.category)) {
    pool.push(...(isEng ? matched.distractorsEng : matched.distractorsOdia));
  }

  // 2. Domain-coherent distractors matching exact conceptual category (script->script, decipherer->decipherer, year->year, etc.)
  pool.push(...getCategoryDistractors(qConcept, correctAns, isEng));

  // 3. Borrow peer answers ONLY from questions of the EXACT SAME conceptual category (never mix scripts with rulers or dates!)
  for (const other of allQuestions) {
    const candidate = (other.correctAnswer || '').trim();
    if (!candidate || isPlaceholderOrMissingAnswer(candidate) || candidate.length > 65) continue;
    const otherConcept = classifyQuestionConcept(other.question, candidate);
    if (otherConcept === qConcept && otherConcept !== 'general') {
      pool.push(candidate);
    }
  }

  // Fallback only within non-conflicting general pool if still < 3 unique distractors
  if (qConcept === 'general') {
    pool.push(...getCategoryDistractors('general', correctAns, isEng));
  }

  const uniqueDistractors: string[] = [];
  const normCorrect = correctAns.trim().toLowerCase();
  const rootCorrect = stripParenNorm(correctAns);

  for (const d of pool) {
    const clean = d.trim();
    const normD = clean.toLowerCase();
    const rootD = stripParenNorm(clean);

    const overlapsCorrect =
      normCorrect.length > 0 &&
      (normD === normCorrect ||
        (rootCorrect.length >= 2 && rootD === rootCorrect) ||
        (normCorrect === 'delhi' && normD === 'new delhi') ||
        (normCorrect === 'new delhi' && normD === 'delhi'));

    const alreadyAdded = uniqueDistractors.some((u) => {
      const nu = u.toLowerCase();
      const ru = stripParenNorm(u);
      return nu === normD || (rootD.length >= 2 && ru === rootD);
    });

    if (clean && !overlapsCorrect && !alreadyAdded) {
      uniqueDistractors.push(clean);
    }
    if (uniqueDistractors.length === 3) break;
  }

  if (!correctAns.trim()) {
    return uniqueDistractors.slice(0, 4);
  }

  const hash = questionText.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const insertPos = hash % (uniqueDistractors.length + 1);
  const result = [...uniqueDistractors];
  result.splice(insertPos, 0, correctAns.trim());
  return result.slice(0, 4);
}

function interrogativeToBlank(question: string, answer: string, isEng: boolean): string {
  const q = question.trim();
  if (/_{2,}|\.{3,}/.test(q)) return q;

  // If answer appears verbatim inside question text (e.g. from statement), mask it directly
  if (answer && answer.trim().length > 1) {
    const escaped = answer.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(q)) {
      return q.replace(regex, '________').replace(/\?$/, '.');
    }
  }

  const noQ = q.replace(/\?$/, '').trim();

  // "Who founded X" / "Who wrote X" / "Who was X" -> "________ founded X."
  const whoVerbMatch = noQ.match(/^(?:Who|Which\s+(?:city|ruler|king|emperor|person|author|poet|traveller|pilgrim|dynasty|inscription|site|port)|What\s+city)\s+(.+)$/i);
  if (whoVerbMatch) {
    return `________ ${whoVerbMatch[1]}.`;
  }

  // "What is the capital of India" -> "________ is the capital of India."
  const whatIsMatch = noQ.match(/^What\s+(is|was|are|were)\s+(.+)$/i);
  if (whatIsMatch) {
    return `________ ${whatIsMatch[1]} ${whatIsMatch[2]}.`;
  }

  // "What is X called" -> "X is called ________."
  const calledMatch = noQ.match(/^What\s+(is|was)\s+(.+?)\s+called$/i);
  if (calledMatch) {
    return `${calledMatch[2]} ${calledMatch[1]} called ________.`;
  }

  // "In which year was X" -> "X took place in the year ________."
  const yearMatch = noQ.match(/^In which (?:year|century|period)\s+(?:did|was)\s+(.+)$/i);
  if (yearMatch) {
    return `${yearMatch[1]} took place in ________.`;
  }

  // Odia interrogatives: "... କିଏ?", "... କିଏ ଥିଲେ?", "... କଣ କୁହାଯାଏ?", "... କେଉଁ ..."
  if (/କିଏ\s*[?？]?$/.test(q)) {
    return q.replace(/କିଏ\s*[?？]?$/, '________ ଅଟନ୍ତି।');
  }
  if (/କିଏ(?=\s)/.test(q)) {
    return q.replace(/କିଏ(?=\s)/, '________').replace(/[?？]$/, '।');
  }
  if (/କଣ\s*କୁହାଯାଏ\s*[?？]?$/.test(q)) {
    return q.replace(/କଣ\s*କୁହାଯାଏ\s*[?？]?$/, '________ କୁହାଯାଏ।');
  }
  if (/କେଉଁ\s+(?:ସହର|ଶାସକ|ରାଜା|ସ୍ଥାନ|ବର୍ଷ|ଶିଳାଲେଖ|ଗ୍ରନ୍ଥ)/.test(q)) {
    return q.replace(/କେଉଁ\s+(ସହର|ଶାସକ|ରାଜା|ସ୍ଥାନ|ବର୍ଷ|ଶିଳାଲେଖ|ଗ୍ରନ୍ଥ)/, '________ ($1)').replace(/[?？]$/, '।');
  }

  return isEng ? `${noQ} — ________.` : `${noQ} — ________।`;
}

function qaToTrueFalseStatement(question: string, answer: string): string {
  const q = question.trim();
  const ans = answer.trim();
  if (!ans) return q.replace(/\s*\((?:True\s*\/\s*False|ସତ୍ୟ\s*\/\s*ମିଥ୍ୟା)\)\s*/gi, '').trim();

  if (/_{2,}|\.{3,}/.test(q)) {
    return q.replace(/_{2,}|\.{3,}/, ans).replace(/\?$/, '.');
  }

  const noQ = q.replace(/[?？]$/, '').trim();
  const whMatch = noQ.match(/^(?:Who|What|Which\s+(?:city|ruler|king|emperor|person|author|poet|traveller|pilgrim|dynasty|inscription|site|port))\s+(.+)$/i);
  if (whMatch) {
    const rest = whMatch[1].trim();
    return `${ans} ${rest}.`;
  }

  const yearMatch = noQ.match(/^In which year\s+(?:did|was)\s+(.+)$/i);
  if (yearMatch) {
    return `${yearMatch[1]} occurred in ${ans}.`;
  }

  if (/କିଏ|କଣ|କେଉଁ/.test(noQ)) {
    return noQ.replace(/(?:କିଏ|କଣ|କେଉଁ[^\s]*)/, ans) + '।';
  }

  return `${noQ} (${ans})`;
}

function buildQuestionForMarks(
  baseQuestion: string,
  answer: string,
  explanation: string,
  targetPattern: QuestionPattern,
  marks: number,
  isEng: boolean
): { questionText: string; answerOut: string; modelAnswer: string; markingRubric: string; keywords: string[] } {
  const cleanQ = /_{2,}|\.{3,}/.test(baseQuestion)
    ? baseQuestion.replace(/_{2,}|\.{3,}/, isEng ? 'what' : 'କଣ')
    : baseQuestion;

  const baseFact = answer && explanation && !explanation.toLowerCase().includes(answer.toLowerCase())
    ? `${answer}. ${explanation}`
    : explanation || answer;

  if (targetPattern === 'short' || targetPattern === 'long' || marks >= 2) {
    const cleanStem = cleanQ.replace(/\s*\((?:True\s*\/\s*False|ସତ୍ୟ\s*\/\s*ମିଥ୍ୟା)\)\s*/gi, '').trim();
    let finalQ = cleanStem;
    if (marks >= 8 && !/\b(discuss|explain in detail|analyze|evaluate|describe|ବିସ୍ତୃତ|ବର୍ଣ୍ଣନା|ଆଲୋଚନା)\b/i.test(cleanStem)) {
      finalQ = isEng
        ? `Discuss in detail: ${cleanStem.replace(/\?$/, '')}.`
        : `${cleanStem.replace(/[?？।]$/, '')} — ବିସ୍ତୃତ ଭାବରେ ଆଲୋଚନା କରନ୍ତୁ।`;
    } else if (marks >= 5 && !/\b(discuss|explain|describe|outline|ଆଲୋଚନା|ବର୍ଣ୍ଣନା)\b/i.test(cleanStem)) {
      finalQ = isEng
        ? `Explain briefly: ${cleanStem.replace(/\?$/, '')}.`
        : `${cleanStem.replace(/[?？।]$/, '')} — ସଂକ୍ଷିପ୍ତ ବର୍ଣ୍ଣନା କରନ୍ତୁ।`;
    }

    let modelAnswer = answer;
    let markingRubric = isEng ? '1 mark for accurate factual answer.' : 'ସଠିକ୍ ତଥ୍ୟ ପାଇଁ ୧ ମାର୍କ।';

    if (marks === 2) {
      modelAnswer = baseFact || answer;
      markingRubric = isEng
        ? '2 Marks: 1 mark for direct factual identification + 1 mark for historical context.'
        : '୨ ମାର୍କ: ସଠିକ୍ ଉତ୍ତର (୧ ମାର୍କ) + ପ୍ରାସଙ୍ଗିକ ଐତିହାସିକ ତଥ୍ୟ (୧ ମାର୍କ)।';
    } else if (marks === 5) {
      modelAnswer = answer
        ? isEng
          ? `1. Key Fact: ${answer}.\n2. Historical Context: ${explanation || baseFact}\n3. Significance: Directly supported by primary historical evidence.`
          : `୧. ମୁଖ୍ୟ ତଥ୍ୟ: ${answer}।\n୨. ଐତିହାସିକ ପୃଷ୍ଠଭୂମି: ${explanation || baseFact}\n୩. ଗୁରୁତ୍ୱ: ପ୍ରାମାଣିକ ଐତିହାସିକ ଉତ୍ସ ଅନୁସାରେ ପ୍ରତିଷ୍ଠିତ।`
        : explanation;
      markingRubric = isEng
        ? '5 Marks: Core point (2m) + Historical details & context (2m) + Conclusion (1m).'
        : '୫ ମାର୍କ: ମୁଖ୍ୟ ତଥ୍ୟ (୨), ଐତିହାସିକ ବିବରଣୀ (୨), ଉପସଂହାର (୧)।';
    } else if (marks >= 8) {
      modelAnswer = answer
        ? isEng
          ? `Introduction: ${answer}.\nKey Historical Points:\n- ${explanation || baseFact}\n- Core Term / Period: ${answer}\nConclusion: Represents an essential factual pillar in this historical topic.`
          : `ଉପକ୍ରମ: ${answer}।\nମୁଖ୍ୟ ଐତିହାସିକ ବିନ୍ଦୁ:\n- ${explanation || baseFact}\n- ପ୍ରମୁଖ ତଥ୍ୟ: ${answer}\nଉପସଂହାର: ଏହି ଐତିହାସିକ ଅଧ୍ୟାୟର ଏକ ଗୁରୁତ୍ୱପୂର୍ଣ୍ଣ ଅଂଶ।`
        : explanation;
      markingRubric = isEng
        ? '8 Marks: Introduction (2m) + Structured historical analysis & facts (4m) + Conclusion (2m).'
        : '୮ ମାର୍କ: ଉପକ୍ରମ (୨), ବିସ୍ତୃତ ଐତିହାସିକ ବିଶ୍ଳେଷଣ (୪), ଉପସଂହାର (୨)।';
    }

    const keywords = [answer, ...cleanStem.split(/\s+/).filter((w) => w.length > 4)].filter(Boolean).slice(0, 6);
    return { questionText: finalQ, answerOut: answer, modelAnswer, markingRubric, keywords };
  }

  return {
    questionText: cleanQ,
    answerOut: answer,
    modelAnswer: answer,
    markingRubric: isEng ? '1 mark for exact answer.' : 'ସଠିକ୍ ଉତ୍ତର ପାଇଁ ୧ ମାର୍କ।',
    keywords: answer ? [answer] : []
  };
}

export interface ConvertFormatOptions {
  targetPattern: 'auto' | QuestionPattern;
  targetMarks?: number;
  targetLanguage?: 'bilingual' | 'odia' | 'english';
  allQuestions?: Question[];
}

export function convertQuestionFormat(q: Question, opts: ConvertFormatOptions): Question {
  const {
    targetPattern,
    targetMarks,
    targetLanguage = 'bilingual',
    allQuestions = [q]
  } = opts;
  const isEng = targetLanguage === 'english';
  const sourceBase = (q.sourceText || q.question || '').trim();
  const rawQ = (q.question || '').trim();

  // Preserve underlying factual answer across True/False -> Blanks/MCQ/Short round-trips!
  const isBooleanAns = (s?: string) => {
    const low = (s || '').trim().toLowerCase();
    return low === 'true' || low === 'false' || low.includes('ସତ୍ୟ (true)') || low.includes('ମିଥ୍ୟା (false)') || s === 'ସତ୍ୟ' || s === 'ମିଥ୍ୟା';
  };
  const restoringFromTf =
    q.pattern === 'true_false' &&
    targetPattern !== 'true_false' &&
    targetPattern !== 'auto' &&
    Boolean(q.factualAnswer && !isPlaceholderOrMissingAnswer(q.factualAnswer));

  const rawExistingAns = restoringFromTf
    ? q.factualAnswer!.trim()
    : !isPlaceholderOrMissingAnswer(q.correctAnswer)
    ? q.correctAnswer.trim()
    : !isPlaceholderOrMissingAnswer(q.modelAnswer) && (q.pattern === 'short' || q.pattern === 'long')
    ? q.modelAnswer!.trim()
    : '';

  const userHasAnswer =
    Boolean(rawExistingAns) &&
    !(q.pattern === 'true_false' && targetPattern !== 'true_false' && targetPattern !== 'auto' && isBooleanAns(rawExistingAns));
  const existingAnswer = userHasAnswer ? rawExistingAns : '';

  // Classify the true conceptual category requested by THIS exact question
  const qConcept = classifyQuestionConcept(rawQ, existingAnswer);

  // Match verified curriculum knowledge ONLY when conceptually compatible AND consistent with any user answer!
  const matched = findVerifiedKnowledgeMatch(rawQ, existingAnswer, qConcept, userHasAnswer);

  const sentenceAnalysis = analyzeFactualSentence(rawQ, isEng) || analyzeFactualSentence(sourceBase, isEng);
  const blankExtractedFromSource = extractBlankAnswerFromSource(rawQ, sourceBase);

  // Detect if input is only an answer term/short keyword with no question mark/blank/separate Ans
  const looksLikeQuestionOrPrompt = /^(?:what|who|which|where|when|why|how|explain|discuss|describe|write|define|list|state|unverified|କେଉଁ|କିଏ|କଣ|କାହିଁକି|କେବେ|ବର୍ଣ୍ଣନା)\b/i.test(rawQ);
  const looksLikeOnlyAnswerTerm =
    !q.needsReview &&
    !userHasAnswer &&
    !sentenceAnalysis &&
    !blankExtractedFromSource &&
    !looksLikeQuestionOrPrompt &&
    !rawQ.includes('?') &&
    !rawQ.includes('？') &&
    !/_{2,}|\.{3,}/.test(rawQ) &&
    rawQ.split(/\s+/).length <= 5;

  let workingQuestion = rawQ;
  let ansText = existingAnswer;

  // Discard stale generic boilerplate so explanations always stay grounded to THIS exact question + answer
  const hasRealUserExp =
    q.explanationCorrect &&
    !q.explanationCorrect.includes('ପ୍ରାମାଣିକ ଅଟେ।') &&
    !q.explanationCorrect.includes('Historical Answer') &&
    !q.explanationCorrect.startsWith('Verified answer:') &&
    !q.explanationCorrect.startsWith('ପ୍ରଦତ୍ତ ତଥ୍ୟ ଅନୁଯାୟୀ') &&
    !q.explanationCorrect.startsWith('ପ୍ରଶ୍ନ "') &&
    !q.explanationCorrect.startsWith('For "');

  let expText = hasRealUserExp ? q.explanationCorrect.trim() : '';
  let needsReview = Boolean(q.needsReview);
  let reviewReason = q.reviewReason || '';
  let resolvedFromSourceOrKnowledge = false;

  if (sentenceAnalysis) {
    if (!ansText) {
      ansText = sentenceAnalysis.answer;
      resolvedFromSourceOrKnowledge = true;
    }
    if (!expText) expText = sentenceAnalysis.explanation;
  } else if (blankExtractedFromSource) {
    if (!ansText) {
      ansText = blankExtractedFromSource;
      resolvedFromSourceOrKnowledge = true;
    }
  } else if (looksLikeOnlyAnswerTerm) {
    ansText = rawQ;
    const onlyTermConcept = classifyQuestionConcept('', rawQ);
    const reverseMatch = findVerifiedKnowledgeMatch(rawQ, rawQ, onlyTermConcept, false);
    if (reverseMatch) {
      workingQuestion = isEng
        ? reverseMatch.reverseQuestionEng || `Identify the historical significance of ${rawQ}?`
        : reverseMatch.reverseQuestionOdia || `${rawQ} କେଉଁ ଐତିହାସିକ ଘଟଣା କିମ୍ବା ବିଷୟ ସହିତ ସମ୍ପର୍କିତ?`;
      if (!expText) expText = isEng ? reverseMatch.explanationEng : reverseMatch.explanationOdia;
      resolvedFromSourceOrKnowledge = true;
    } else {
      workingQuestion = isEng
        ? `Write the historical question/context for the answer "${ansText}"`
        : `"${ansText}" ଉତ୍ତର ପାଇଁ ଉପଯୁକ୍ତ ଐତିହାସିକ ପ୍ରଶ୍ନ ଯାଞ୍ଚ କରନ୍ତୁ`;
      needsReview = true;
      reviewReason = isEng
        ? `Only answer "${ansText}" was supplied without enough context — review or use Online AI to generate a verified question.`
        : `କେବଳ "${ansText}" ଉତ୍ତର ଦିଆଯାଇଛି — ସଠିକ୍ ପ୍ରଶ୍ନ ପାଇଁ ଯାଞ୍ଚ କରନ୍ତୁ କିମ୍ବା Online AI ବ୍ୟବହାର କରନ୍ତୁ।`;
    }
  } else if (!ansText && matched) {
    ansText = isEng ? matched.answerEng : matched.answerOdia;
    if (!expText) expText = isEng ? matched.explanationEng : matched.explanationOdia;
    resolvedFromSourceOrKnowledge = true;
  }

  // When an unflagged blank/question recovered a valid verified answer, clear stale missing-answer review flag
  if (ansText && (userHasAnswer || resolvedFromSourceOrKnowledge)) {
    needsReview = false;
    reviewReason = '';
  }

  // Preserve original non-boolean entity answer for round-trip T/F conversions
  const preservedFactualAnswer =
    (q.factualAnswer && !isBooleanAns(q.factualAnswer) ? q.factualAnswer : '') ||
    (ansText && !isBooleanAns(ansText) ? ansText : '');

  // Strictly match explanation to THIS question and THIS answer (NEVER attach an unrelated entry's explanation!)
  if (!expText && ansText) {
    if (matched && answerMatchesEntry(ansText, matched)) {
      expText = isEng ? matched.explanationEng : matched.explanationOdia;
    } else {
      const cleanStem = workingQuestion.replace(/_{2,}|\.{3,}/, ansText);
      expText = isEng
        ? `For "${workingQuestion}", "${ansText}" is the verified answer (${cleanStem}).`
        : `ପ୍ରଶ୍ନ "${workingQuestion}" ଅନୁଯାୟୀ "${ansText}" ସଠିକ୍ ଉତ୍ତର ଅଟେ।`;
    }
  }

  // Flag missing answer honestly instead of ever inserting fake placeholders!
  if (!ansText) {
    needsReview = true;
    if (!reviewReason) {
      reviewReason = isEng
        ? 'Correct answer is missing or ambiguous in the pasted text — teacher review required.'
        : 'ଏହି ପ୍ରଶ୍ନର ସଠିକ୍ ଉତ୍ତର ପେଷ୍ଟ୍ ତଥ୍ୟରେ ମିଳିଲା ନାହିଁ — ଶିକ୍ଷକ ସମୀକ୍ଷା ଆବଶ୍ୟକ।';
    }
  } else if (reviewReason && !needsReview) {
    reviewReason = '';
  }

  // Decide target pattern (PRESERVE Fill-in-the-Blanks unless explicitly converted!)
  let finalPattern: QuestionPattern = q.pattern || 'blanks';
  if (targetPattern !== 'auto') {
    finalPattern = targetPattern;
  } else if (/_{2,}|\.{3,}/.test(workingQuestion)) {
    finalPattern = 'blanks';
  } else if (sentenceAnalysis) {
    finalPattern = targetMarks && targetMarks >= 2 ? (targetMarks >= 5 ? 'long' : 'short') : 'short';
  } else if (q.options && q.options.length >= 2 && finalPattern !== 'true_false') {
    finalPattern = 'mcq';
  }

  // Decide marks (explicit targetMarks overrides default pattern marks!)
  const resolvedMarks =
    typeof targetMarks === 'number' && targetMarks > 0
      ? targetMarks
      : q.marks || (finalPattern === 'long' ? 5 : finalPattern === 'short' ? 2 : 1);

  if (finalPattern === 'mcq') {
    const mcqQuestion = sentenceAnalysis
      ? sentenceAnalysis.interrogativeQuestion
      : workingQuestion;

    // Re-classify on final mcq stem + ansText so script/decipherer/year/book category stays 100% accurate
    const finalConcept = classifyQuestionConcept(mcqQuestion, ansText);

    // Preserve user's original options only when already valid (4 unique options containing ansText and NOT coming from True/False)
    const hasCustomMcqOptions =
      q.pattern === 'mcq' &&
      Array.isArray(q.options) &&
      q.options.length === 4 &&
      new Set(q.options.map((o) => o.trim().toLowerCase())).size === 4 &&
      (!ansText || q.options.some((o) => o.trim().toLowerCase() === ansText.toLowerCase()));

    const opts = hasCustomMcqOptions
      ? q.options!
      : buildSmartMcqOptions(
          ansText,
          mcqQuestion,
          allQuestions,
          matched,
          finalConcept,
          isEng
        );

    const incorrectExp = ansText
      ? opts.filter((o) => o !== ansText).map((o) => `"${o}" is not the correct answer for "${mcqQuestion}".`)
      : undefined;

    return attachStage2Verification(
      {
        ...q,
        question: mcqQuestion,
        pattern: 'mcq',
        marks: resolvedMarks,
        options: opts,
        correctAnswer: ansText,
        factualAnswer: preservedFactualAnswer || undefined,
        explanationCorrect: expText,
        explanationIncorrect: incorrectExp,
        needsReview,
        reviewReason: needsReview ? reviewReason : undefined,
        sourceText: sourceBase
      },
      {
        matched,
        userHasAnswer,
        resolvedFromSourceOrKnowledge,
        hasSentenceOrBlankSource: Boolean(sentenceAnalysis || blankExtractedFromSource),
        isEng
      }
    );
  }

  if (finalPattern === 'blanks') {
    const blankQuestion = sentenceAnalysis
      ? sentenceAnalysis.blankQuestion
      : interrogativeToBlank(workingQuestion, ansText, isEng);

    // Guarantee blank answer recovery from sourceBase if ansText was somehow still empty
    let finalBlankAns = ansText || extractBlankAnswerFromSource(blankQuestion, sourceBase);
    let finalBlankReview = needsReview;
    let finalBlankReason = reviewReason;
    if (finalBlankAns && !ansText) {
      finalBlankReview = false;
      finalBlankReason = '';
    } else if (!finalBlankAns) {
      finalBlankReview = true;
      finalBlankReason =
        finalBlankReason ||
        (isEng
          ? 'Fill-in-the-blanks question has no verified Correct Answer — teacher review required.'
          : 'ଶୂନ୍ୟସ୍ଥାନ ପ୍ରଶ୍ନର ସଠିକ୍ ଉତ୍ତର ମିଳିଲା ନାହିଁ — ଶିକ୍ଷକ ସମୀକ୍ଷା ଆବଶ୍ୟକ।');
    }

    let blankBuilt: Question = {
      ...q,
      question: blankQuestion,
      pattern: 'blanks',
      marks: resolvedMarks,
      options: undefined,
      correctAnswer: finalBlankAns,
      factualAnswer: finalBlankAns || preservedFactualAnswer || undefined,
      explanationCorrect: expText,
      explanationIncorrect: undefined,
      needsReview: finalBlankReview,
      reviewReason: finalBlankReview ? finalBlankReason : undefined,
      sourceText: sourceBase
    };
    return attachStage2Verification(blankBuilt, {
      matched,
      userHasAnswer,
      resolvedFromSourceOrKnowledge,
      hasSentenceOrBlankSource: Boolean(sentenceAnalysis || blankExtractedFromSource),
      isEng
    });
  }

  if (finalPattern === 'true_false') {
    const tfOpts = isEng ? ['True', 'False'] : ['ସତ୍ୟ (True)', 'ମିଥ୍ୟା (False)'];
    const isExplicitFalse =
      ansText.toLowerCase() === 'false' || ansText.includes('ମିଥ୍ୟା');
    const isExplicitTrue =
      ansText.toLowerCase() === 'true' || ansText.includes('ସତ୍ୟ');

    let statement = sentenceAnalysis
      ? sentenceAnalysis.trueStatement
      : qaToTrueFalseStatement(workingQuestion, ansText);
    statement = statement.replace(/\s*\((?:True\s*\/\s*False|ସତ୍ୟ\s*\/\s*ମିଥ୍ୟା)\)\s*/gi, '').trim();

    let tfAnswer = '';
    if (isExplicitFalse) {
      tfAnswer = tfOpts[1];
    } else if (isExplicitTrue || sentenceAnalysis || (ansText && !needsReview)) {
      tfAnswer = tfOpts[0];
    } else {
      needsReview = true;
      if (!reviewReason) {
        reviewReason = isEng
          ? 'Cannot confirm True/False without verified answer — teacher review required.'
          : 'ସଠିକ୍ ଉତ୍ତର ବିନା ସତ୍ୟ/ମିଥ୍ୟା ନିର୍ଦ୍ଧାରଣ ଅସମ୍ଭବ — ଯାଞ୍ଚ କରନ୍ତୁ।';
      }
    }

    return attachStage2Verification(
      {
        ...q,
        question: statement,
        pattern: 'true_false',
        marks: resolvedMarks,
        options: tfOpts,
        correctAnswer: tfAnswer,
        factualAnswer: preservedFactualAnswer || undefined,
        explanationCorrect: expText,
        explanationIncorrect: undefined,
        needsReview,
        reviewReason: needsReview ? reviewReason : undefined,
        sourceText: sourceBase
      },
      {
        matched,
        userHasAnswer,
        resolvedFromSourceOrKnowledge,
        hasSentenceOrBlankSource: Boolean(sentenceAnalysis || blankExtractedFromSource),
        isEng
      }
    );
  }

  if (finalPattern === 'short' || finalPattern === 'long') {
    const stemBase = sentenceAnalysis ? sentenceAnalysis.interrogativeQuestion : workingQuestion;
    const built = buildQuestionForMarks(stemBase, ansText, expText, finalPattern, resolvedMarks, isEng);

    return attachStage2Verification(
      {
        ...q,
        question: built.questionText,
        pattern: finalPattern,
        marks: resolvedMarks,
        options: undefined,
        correctAnswer: built.answerOut,
        factualAnswer: preservedFactualAnswer || undefined,
        modelAnswer: built.modelAnswer,
        markingRubric: built.markingRubric,
        keywords: built.keywords,
        explanationCorrect: expText,
        explanationIncorrect: undefined,
        needsReview,
        reviewReason: needsReview ? reviewReason : undefined,
        sourceText: sourceBase
      },
      {
        matched,
        userHasAnswer,
        resolvedFromSourceOrKnowledge,
        hasSentenceOrBlankSource: Boolean(sentenceAnalysis || blankExtractedFromSource),
        isEng
      }
    );
  }

  // one_word
  const oneWordQ = sentenceAnalysis ? sentenceAnalysis.interrogativeQuestion : workingQuestion;
  return attachStage2Verification(
    {
      ...q,
      question: /_{2,}|\.{3,}/.test(oneWordQ) ? oneWordQ : oneWordQ,
      pattern: 'one_word',
      marks: resolvedMarks,
      options: undefined,
      correctAnswer: ansText,
      factualAnswer: preservedFactualAnswer || undefined,
      explanationCorrect: expText,
      explanationIncorrect: undefined,
      needsReview,
      reviewReason: needsReview ? reviewReason : undefined,
      sourceText: sourceBase
    },
    {
      matched,
      userHasAnswer,
      resolvedFromSourceOrKnowledge,
      hasSentenceOrBlankSource: Boolean(sentenceAnalysis || blankExtractedFromSource),
      isEng
    }
  );
}

interface Stage2Context {
  matched?: HistoryKnowledgeEntry;
  userHasAnswer: boolean;
  resolvedFromSourceOrKnowledge: boolean;
  hasSentenceOrBlankSource: boolean;
  isEng: boolean;
}

function attachStage2Verification(q: Question, ctx: Stage2Context): Question {
  const { matched, userHasAnswer, resolvedFromSourceOrKnowledge, hasSentenceOrBlankSource, isEng } = ctx;
  const ans = (q.correctAnswer || '').trim();
  const originalAnswer = q.originalAnswer ?? (userHasAnswer ? ans : undefined);
  const generatedAnswer = !userHasAnswer && ans ? ans : q.generatedAnswer;
  const isBool =
    q.pattern === 'true_false' ||
    /^(?:true|false|ସତ୍ୟ|ମିଥ୍ୟା|ସତ୍ୟ \(true\)|ମିଥ୍ୟା \(false\))$/i.test(ans);

  // Case C independent historical accuracy & role-consistency check (NEVER silently overwrites teacher's originalAnswer!)
  if (userHasAnswer && !isBool && !matched && !q.hasManualEdit) {
    const qConcept = classifyQuestionConcept(q.question, '');
    const conflict = findStrongQuestionKnowledgeMatch(q.question, qConcept);
    if (conflict && !answerMatchesEntry(ans, conflict.entry)) {
      const suggested = isEng ? conflict.entry.answerEng : conflict.entry.answerOdia;
      const reason = isEng
        ? `Supplied answer "${ans}" conflicts with verified historical record for ${conflict.entry.role || qConcept} ("${suggested}"). Review or accept suggestion.`
        : `ପ୍ରଦତ୍ତ ଉତ୍ତର "${ans}" ପ୍ରାମାଣିକ ଐତିହାସିକ ତଥ୍ୟ ("${suggested}") ସହିତ ମେଳ ଖାଉନାହିଁ — ଦୟାକରି ଯାଞ୍ଚ କରନ୍ତୁ।`;
      return {
        ...q,
        originalAnswer,
        generatedAnswer,
        suggestedAnswer: suggested,
        correctionReason: reason,
        evidenceSource: conflict.entry.evidenceSource,
        disputedNote: conflict.entry.disputedNote,
        verificationStatus: 'NEEDS_REVIEW',
        needsReview: true,
        reviewReason: reason
      };
    }
  }

  // Verified by established historical knowledge base with evidence source
  if (
    ans &&
    !q.needsReview &&
    matched &&
    (isBool || answerMatchesEntry(ans, matched) || resolvedFromSourceOrKnowledge)
  ) {
    return {
      ...q,
      originalAnswer,
      generatedAnswer,
      verifiedAnswer: ans,
      suggestedAnswer: undefined,
      correctionReason: undefined,
      evidenceSource: matched.evidenceSource || q.evidenceSource || 'Indian & Odisha Curriculum History Knowledge Base',
      disputedNote: matched.disputedNote || q.disputedNote,
      verificationStatus: 'VERIFIED'
    };
  }

  // Supported directly from teacher-supplied input / factual sentence / Q&A without contradiction
  if (
    ans &&
    !isPlaceholderOrMissingAnswer(ans) &&
    !q.needsReview &&
    (userHasAnswer || hasSentenceOrBlankSource || resolvedFromSourceOrKnowledge || q.hasManualEdit)
  ) {
    return {
      ...q,
      originalAnswer,
      generatedAnswer,
      suggestedAnswer: undefined,
      correctionReason: undefined,
      verificationStatus: 'SOURCE_SUPPORTED'
    };
  }

  return {
    ...q,
    originalAnswer,
    generatedAnswer,
    verificationStatus: 'NEEDS_REVIEW',
    needsReview: true
  };
}

/** Stage 1: Parse/convert raw questions & generate answers/options/explanations per item */
export function stage1GenerateQuestions(
  questions: Question[],
  targetPattern: 'auto' | QuestionPattern = 'auto',
  targetLanguage: 'bilingual' | 'odia' | 'english' = 'bilingual',
  targetMarks?: number
): Question[] {
  return questions.map((q) =>
    convertQuestionFormat(q, {
      targetPattern,
      targetMarks,
      targetLanguage,
      allQuestions: questions
    })
  );
}

/** Stage 2: Independent validation of Q-A consistency, roles, options, and verification badges */
export function stage2VerifyQuestions(
  questions: Question[],
  targetLanguage: 'bilingual' | 'odia' | 'english' = 'bilingual'
): Question[] {
  const isEng = targetLanguage === 'english';
  return questions.map((q, idx) => {
    const val = validateQuestionItem(q, idx, questions, []);
    let status: VerificationStatus = q.verificationStatus || 'SOURCE_SUPPORTED';
    let needsReview = Boolean(q.needsReview) || !val.isValid;
    let reviewReason = q.reviewReason || (!val.isValid ? val.errors[0] : '');

    if (q.suggestedAnswer && !q.hasManualEdit) {
      status = 'NEEDS_REVIEW';
      needsReview = true;
    } else if (needsReview || !val.isValid || isPlaceholderOrMissingAnswer(q.correctAnswer)) {
      status = 'NEEDS_REVIEW';
      needsReview = true;
      if (!reviewReason && val.errors.length > 0) reviewReason = val.errors[0];
    } else if (!q.hasManualEdit && (q.verifiedAnswer || q.evidenceSource)) {
      status = 'VERIFIED';
    } else {
      status = 'SOURCE_SUPPORTED';
    }

    if (q.pattern === 'mcq' && Array.isArray(q.options) && q.options.length === 4 && q.correctAnswer) {
      const hasMatch = q.options.some((o) => o.trim().toLowerCase() === q.correctAnswer.trim().toLowerCase());
      if (!hasMatch && !isEng) {
        status = 'NEEDS_REVIEW';
        needsReview = true;
      }
    }

    return {
      ...q,
      verificationStatus: status,
      needsReview,
      reviewReason: needsReview ? reviewReason || undefined : undefined
    };
  });
}

export function autoSolveAndCompleteHistoryQuestions(
  questions: Question[],
  targetPattern: 'auto' | QuestionPattern = 'auto',
  targetLanguage: 'bilingual' | 'odia' | 'english' = 'bilingual',
  targetMarks?: number
): Question[] {
  const stage1 = stage1GenerateQuestions(questions, targetPattern, targetLanguage, targetMarks);
  return stage2VerifyQuestions(stage1, targetLanguage);
}

export function buildUniversalAiPrompt(options: {
  rawText: string;
  paperName: string;
  chapterName: string;
  targetPattern: 'auto' | QuestionPattern;
  targetMarks: number;
  targetLanguage: 'bilingual' | 'odia' | 'english';
}): string {
  const { rawText, paperName, chapterName, targetPattern, targetMarks, targetLanguage } = options;

  const patternInstruction =
    targetPattern === 'auto'
      ? 'Preserve exact format of supplied questions: keep Fill in the Blanks with ________ as "blanks", MCQs as "mcq", True/False as "true_false", One Word as "one_word". Only create new questions when raw notes or answers alone are provided.'
      : `Convert EVERY generated item into "${targetPattern}" format while strictly preserving each question's exact historical answer.`;

  const marksInstruction = `Target Marks per question: ${targetMarks} Mark(s). Scale depth accurately: 1 Mark = concise 1-word/1-fact answer; 2 Marks = brief 2-point answer (~25-45 words); 5 Marks = structured multi-point answer; 8 Marks = detailed analytical answer with introduction, key facts, and conclusion.`;

  const langInstruction =
    targetLanguage === 'odia'
      ? 'Respond in Odia language.'
      : targetLanguage === 'english'
      ? 'Respond in English language.'
      : 'Preserve the original language of the input (Odia, English, or Bilingual) clearly.';

  return `You are an expert Indian & Odisha College Examination Question Setter.
Paper: "${paperName}"
Chapter: "${chapterName}"

TEACHER INPUT (May contain any of: Q&A pairs, only answers, a single factual sentence like "Delhi is the capital of India.", multiple facts, Fill in the Blanks, MCQs with or without options, True/False, Short/Long notes, trailing Answer Key, Odia, English, or mixed text):
"""
${rawText.trim()}
"""

STRICT RULES:
1. Understand the meaning of ALL supplied content. Preserve exact historical facts, names, dates, places, and sequence. Do NOT drop items or merge distinct questions.
2. ${patternInstruction}
3. ${marksInstruction}
4. ${langInstruction}
5. Format rules:
   - "mcq": Provide EXACTLY 4 distinct topic-relevant options in "options", 1 unambiguous "correctAnswer" matching one option verbatim, and "explanationCorrect".
   - "blanks": Put "________" in "question" representing the exact "correctAnswer".
   - "true_false": Provide a clear declarative statement in "question", options ["True","False"] or ["ସତ୍ୟ (True)","ମିଥ୍ୟା (False)"], and exact "correctAnswer". Never mark a false statement as True.
   - "short" / "long": Provide well-structured "modelAnswer" matching ${targetMarks} marks and concise "correctAnswer".
6. CRITICAL HONESTY, ROLE ACCURACY & CASE C CONFLICT RULE:
   - Never confuse inscription composers vs subject rulers (Allahabad Prashasti composer = Harisena, victories described = Samudragupta), scripts vs languages (Brahmi script vs Prakrit language), or foreign travellers vs reigning rulers (Fa-Hien visited during Chandragupta II's reign).
   - EVERY generated question MUST include a non-empty, verified "correctAnswer" supported by the input or established curriculum facts. For Fill in the Blanks, put the exact missing word/phrase in "correctAnswer" (NEVER leave "correctAnswer" empty).
   - NEVER insert placeholder answers like "ଐତିହାସିକ ଉତ୍ତର" or "Historical Answer", and NEVER invent unsupported historical facts.
   - If teacher input supplied an incorrect/conflicting answer, keep the teacher's supplied answer in "correctAnswer" & "originalAnswer", put the factually accurate answer in "suggestedAnswer", explain why in "correctionReason", and set "verificationStatus": "NEEDS_REVIEW", "needsReview": true.
   - Set "verificationStatus" to "VERIFIED" (supported by historical record in "evidenceSource"), "SOURCE_SUPPORTED" (validly derived from teacher input only), or "NEEDS_REVIEW" (missing, ambiguous, disputed, or conflicting).
7. Output ONLY a valid JSON array (no markdown fences) containing ALL required fields for EVERY item:
[
  {
    "question": "string",
    "questionType": "mcq|blanks|true_false|short|long|one_word",
    "marks": ${targetMarks},
    "options": ["opt1", "opt2", "opt3", "opt4"],
    "correctAnswer": "string",
    "originalAnswer": "string",
    "suggestedAnswer": "string",
    "correctionReason": "string",
    "evidenceSource": "string",
    "verificationStatus": "VERIFIED|SOURCE_SUPPORTED|NEEDS_REVIEW",
    "explanation": "string",
    "modelAnswer": "string",
    "needsReview": false,
    "reviewReason": "",
    "sourceText": "original source snippet"
  }
]`;
}

export function parseAiStructuredResponse(
  rawResponse: string,
  meta: Partial<Question> & {
    targetPattern?: 'auto' | QuestionPattern;
    targetMarks?: number;
    targetLanguage?: 'bilingual' | 'odia' | 'english';
    sourceRawText?: string;
  }
): Question[] {
  const cleaned = (rawResponse || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const jsonStart = cleaned.indexOf('[');
  const jsonEnd = cleaned.lastIndexOf(']');
  const now = new Date().toISOString();

  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const candidateJson = cleaned.slice(jsonStart, jsonEnd + 1);
      const parsed = JSON.parse(candidateJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const mapped: Question[] = parsed
          .filter((item: any) => item && (item.question || item.statement))
          .map((item: any) => {
            const rawPattern = String(item.questionType || item.pattern || meta.targetPattern || 'mcq').trim().toLowerCase() as QuestionPattern;
            const validPattern: QuestionPattern = ['mcq', 'blanks', 'true_false', 'one_word', 'short', 'long'].includes(rawPattern)
              ? rawPattern
              : 'short';
            const qText = String(item.question || item.statement || '').trim();
            const opts = Array.isArray(item.options) && item.options.length > 0 ? item.options.map((o: any) => String(o).trim()).filter(Boolean) : undefined;

            // Accept correctAnswer from standard or alternate AI JSON keys
            const rawAnsCandidate =
              item.correctAnswer ?? item.correct_answer ?? item.answer ?? item.correctOption ?? item.ans ?? '';
            let ans = isPlaceholderOrMissingAnswer(String(rawAnsCandidate)) ? '' : String(rawAnsCandidate).replace(/[.।]+$/, '').trim();

            // Resolve MCQ option letter (e.g. "B" or "(B)" or "B. Harisena") against options[]
            if (ans && opts && opts.length > 0) {
              const letterMatch = ans.match(/^\(?([A-Da-dକ-ଘ1-4])\)?(?:[\.\)\-\:]\s*(.*))?$/);
              if (letterMatch) {
                const ch = letterMatch[1].toUpperCase();
                const idx = ch === 'A' || ch === '1' || ch === 'କ' ? 0 : ch === 'B' || ch === '2' || ch === 'ଖ' ? 1 : ch === 'C' || ch === '3' || ch === 'ଗ' ? 2 : 3;
                if (idx >= 0 && idx < opts.length) ans = opts[idx];
              }
            }

            const srcText = item.sourceText
              ? String(item.sourceText).trim()
              : (meta.sourceRawText || qText).trim();

            // Recover Fill-in-Blanks missing answer from sourceText or raw pasted text before giving up!
            if (!ans && validPattern === 'blanks') {
              ans = extractBlankAnswerFromSource(qText, srcText) || extractBlankAnswerFromSource(qText, meta.sourceRawText);
            }

            // For short/long, fall back to modelAnswer if AI put answer only in modelAnswer
            const modelAnsStr = item.modelAnswer ? String(item.modelAnswer).trim() : undefined;
            if (!ans && (validPattern === 'short' || validPattern === 'long') && modelAnsStr && !isPlaceholderOrMissingAnswer(modelAnsStr)) {
              ans = modelAnsStr;
            }

            const missingAns = !ans;
            const rawStatus = String(item.verificationStatus || '').trim().toUpperCase();
            const parsedStatus: VerificationStatus =
              rawStatus === 'VERIFIED' || rawStatus === 'SOURCE_SUPPORTED' || rawStatus === 'NEEDS_REVIEW'
                ? (rawStatus as VerificationStatus)
                : missingAns || Boolean(item.suggestedAnswer) || Boolean(item.needsReview)
                ? 'NEEDS_REVIEW'
                : item.evidenceSource
                ? 'VERIFIED'
                : 'SOURCE_SUPPORTED';
            return {
              question: qText,
              pattern: validPattern,
              marks: Number(item.marks) || meta.targetMarks || 1,
              options: opts,
              correctAnswer: ans,
              originalAnswer: item.originalAnswer ? String(item.originalAnswer).trim() : ans || undefined,
              suggestedAnswer: item.suggestedAnswer ? String(item.suggestedAnswer).trim() : undefined,
              correctionReason: item.correctionReason ? String(item.correctionReason).trim() : undefined,
              evidenceSource: item.evidenceSource ? String(item.evidenceSource).trim() : undefined,
              disputedNote: item.disputedNote ? String(item.disputedNote).trim() : undefined,
              verificationStatus: parsedStatus,
              explanationCorrect: String(item.explanationCorrect || item.explanation || '').trim(),
              modelAnswer: modelAnsStr,
              needsReview: Boolean(item.needsReview) || missingAns || parsedStatus === 'NEEDS_REVIEW',
              reviewReason: item.reviewReason
                ? String(item.reviewReason).trim()
                : missingAns
                ? 'Correct answer is missing or unsupported — teacher review required.'
                : undefined,
              sourceText: srcText,
              subject: meta.subject || 'History of Odisha',
              department: meta.department || 'History',
              semester: meta.semester || '4th Semester',
              paper: meta.paper || 'Core Paper VII',
              topic: meta.topic || 'Classroom Evaluation',
              language: meta.language || 'bilingual',
              approved: true,
              createdAt: now,
              updatedAt: now
            };
          });

        if (mapped.length > 0) {
          return autoSolveAndCompleteHistoryQuestions(
            mapped,
            meta.targetPattern || 'auto',
            meta.targetLanguage || 'bilingual',
            meta.targetMarks
          );
        }
      }
    } catch {
      // Fall through to structured text parser
    }
  }

  // Fallback to structured text parser + converter
  const textParsed = parseAndConvertPastedText(rawResponse, meta);
  return autoSolveAndCompleteHistoryQuestions(
    textParsed,
    meta.targetPattern || 'auto',
    meta.targetLanguage || 'bilingual',
    meta.targetMarks
  );
}

export interface QuestionValidationResult {
  isValid: boolean;
  needsReview: boolean;
  errors: string[];
  warnings: string[];
}

export interface BatchValidationReport {
  validCount: number;
  reviewCount: number;
  duplicateCount: number;
  results: QuestionValidationResult[];
}

const KNOWN_RULER_TOKENS = ['ଅଶୋକ', 'ଚନ୍ଦ୍ରଗୁପ୍ତ', 'ବିନ୍ଦୁସାର', 'ଖାରବେଳ', 'ସମୁଦ୍ରଗୁପ୍ତ', 'ashoka', 'chandragupta', 'bindusara', 'kharavela', 'samudragupta'];
const KNOWN_STUDY_TOKENS = ['ଅଭିଲେଖ ତତ୍ତ୍ୱ', 'ମୁଦ୍ରାତତ୍ତ୍ୱ', 'ଲିପିତତ୍ତ୍ୱ', 'ପ୍ରତ୍ନତତ୍ତ୍ୱ', 'epigraphy', 'numismatics', 'paleography', 'archaeology'];
const KNOWN_SCRIPT_TOKENS = ['ବ୍ରାହ୍ମୀ', 'ଖରୋଷ୍ଠୀ', 'ଗ୍ରୀକ୍', 'ଆରାମାଇକ୍', 'ଦେବନାଗରୀ', 'brahmi', 'kharoshthi', 'greek', 'aramaic', 'devanagari'];

/**
 * Validates a single parsed/converted question before saving to Question Bank.
 * Checks Q&A consistency, MCQ 4-option relevance & selection, Fill-in-Blanks retention,
 * Explanation consistency, Duplicates, and Missing/Placeholder answers.
 */
export function validateQuestionItem(
  q: Question & { isDuplicate?: boolean; skipThis?: boolean },
  index: number,
  allQuestions: Question[] = [],
  existingBankQuestions: { question: string }[] = []
): QuestionValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const qText = (q.question || '').trim();
  const ans = (q.correctAnswer || '').trim();
  const exp = (q.explanationCorrect || '').trim();
  const qConcept = classifyQuestionConcept(qText, ans);

  // 1. Missing or empty question
  if (qText.length < 4) {
    errors.push('Question text is empty or too short.');
  }

  // 2. Missing, empty, or placeholder answer
  if (isPlaceholderOrMissingAnswer(ans)) {
    errors.push('Correct answer is missing or unverified.');
  }

  // 3. Question–Answer conceptual consistency
  if (ans && qConcept === 'script') {
    const ansLow = ans.toLowerCase();
    if (KNOWN_RULER_TOKENS.some((r) => ansLow.includes(r)) || KNOWN_STUDY_TOKENS.some((s) => ansLow.includes(s))) {
      errors.push(`Answer "${ans}" does not belong to Scripts category for script question.`);
    }
  }
  if (ans && (qConcept === 'decipherer' || qConcept === 'author' || qConcept === 'traveller' || qConcept === 'ruler' || qConcept === 'subject_ruler' || qConcept === 'reigning_ruler')) {
    const ansLow = ans.toLowerCase();
    if (KNOWN_STUDY_TOKENS.some((s) => ansLow.includes(s)) || KNOWN_SCRIPT_TOKENS.some((s) => ansLow.includes(s))) {
      errors.push(`Answer "${ans}" is a discipline/script, not a person required by the question.`);
    }
  }

  // 4. Pattern-specific checks
  if (q.pattern === 'mcq') {
    const opts = Array.isArray(q.options) ? q.options.map((o) => o.trim()).filter(Boolean) : [];
    if (opts.length !== 4) {
      errors.push(`MCQ must have exactly 4 non-empty options (found ${opts.length}).`);
    } else if (new Set(opts.map((o) => stripParenNorm(o) || o.toLowerCase())).size < 4) {
      warnings.push('MCQ options contain duplicate or near-duplicate entries.');
    }

    if (ans && opts.length > 0) {
      const matchedOpt = opts.some(
        (o) => o.toLowerCase() === ans.toLowerCase() || (stripParenNorm(o) && stripParenNorm(o) === stripParenNorm(ans))
      );
      if (!matchedOpt) {
        errors.push(`Correct answer "${ans}" is not selected among the 4 MCQ options.`);
      }
    }

    // Conceptual relevance across MCQ options
    if (qConcept === 'script' && opts.length > 0) {
      const hasRulerOption = opts.some((o) => KNOWN_RULER_TOKENS.some((r) => o.toLowerCase().includes(r)));
      if (hasRulerOption) {
        errors.push('MCQ options contain unrelated ruler names instead of scripts.');
      }
    }
    if ((qConcept === 'decipherer' || qConcept === 'author' || qConcept === 'traveller' || qConcept === 'ruler' || qConcept === 'subject_ruler' || qConcept === 'reigning_ruler') && opts.length > 0) {
      const hasStudyOption = opts.some((o) => KNOWN_STUDY_TOKENS.some((s) => o.toLowerCase().includes(s)));
      if (hasStudyOption) {
        errors.push('MCQ options contain unrelated discipline/study terms instead of historical figures.');
      }
    }
  } else if (q.pattern === 'blanks') {
    if (!/_{2,}|\.{3,}/.test(qText)) {
      warnings.push('Fill-in-the-blanks question does not contain a blank (____) marker.');
    }
  } else if (q.pattern === 'true_false') {
    const lowAns = ans.toLowerCase();
    if (ans && !lowAns.includes('true') && !lowAns.includes('false') && !ans.includes('ସତ୍ୟ') && !ans.includes('ମିଥ୍ୟା')) {
      errors.push('True/False answer must be True or False.');
    }
  }

  // 5. Explanation consistency check
  if (!exp && ans) {
    warnings.push('Explanation is empty — recommended before saving.');
  } else if (exp && ans) {
    const expLow = exp.toLowerCase();
    const ansLow = ans.toLowerCase();
    // Catch cross-topic study-branch definition leakage (e.g., Epigraphy definition attached to James Prinsep), while allowing words like "ପ୍ରତ୍ନତତ୍ତ୍ୱବିତ୍" (archaeologist)
    const expDefinesStudyBranch = /(?:ଅଧ୍ୟୟନକୁ|ଅଧ୍ୟୟନ|study of|science of).*?(?:କୁହାଯାଏ|called|is the study)/i.test(expLow);
    if (expDefinesStudyBranch && qConcept !== 'study_branch') {
      for (const studyTok of KNOWN_STUDY_TOKENS) {
        if (expLow.includes(studyTok) && !ansLow.includes(studyTok) && !qText.toLowerCase().includes(studyTok)) {
          errors.push(`Explanation defines unrelated study branch "${studyTok}" not matching "${ans}".`);
          break;
        }
      }
    }
  }

  // 6. Duplicate detection (existing bank + intra-batch)
  const bankDup = q.isDuplicate || (existingBankQuestions.length > 0 && checkQuestionDuplicate(qText, existingBankQuestions).isDuplicate);
  const intraDup = allQuestions.some(
    (other, oIdx) => oIdx !== index && checkQuestionDuplicate(qText, [{ question: other.question }]).isDuplicate
  );
  if (bankDup || intraDup) {
    warnings.push('Duplicate question detected (already in Question Bank or repeated in batch).');
  }

  const needsReview = Boolean(q.needsReview) || errors.length > 0;
  return {
    isValid: errors.length === 0,
    needsReview,
    errors,
    warnings
  };
}

export function validateQuestionsBatch(
  questions: (Question & { isDuplicate?: boolean; skipThis?: boolean })[],
  existingBankQuestions: { question: string }[] = []
): BatchValidationReport {
  const results = questions.map((q, idx) =>
    validateQuestionItem(q, idx, questions, existingBankQuestions)
  );
  let validCount = 0;
  let reviewCount = 0;
  let duplicateCount = 0;

  questions.forEach((q, idx) => {
    if (q.skipThis) return;
    const res = results[idx];
    if (res.isValid && !res.needsReview) validCount++;
    if (res.needsReview) reviewCount++;
    if (res.warnings.some((w) => w.includes('Duplicate'))) duplicateCount++;
  });

  return {
    validCount,
    reviewCount,
    duplicateCount,
    results
  };
}
