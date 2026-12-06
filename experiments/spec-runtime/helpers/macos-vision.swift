import Foundation
import NaturalLanguage

let maxInputBytes = 8192

func writeJSON(_ object: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
     let text = String(data: data, encoding: .utf8) {
    print(text)
  } else {
    print("{\"available\":false,\"error\":\"SerializationFailed\"}")
  }
}

func readStdinCapped(limit: Int) -> (data: Data, exceeded: Bool) {
  var buffer = Data()
  let handle = FileHandle.standardInput
  while buffer.count <= limit {
    let remaining = (limit + 1) - buffer.count
    let chunk = handle.readData(ofLength: remaining)
    if chunk.isEmpty {
      break
    }
    buffer.append(chunk)
  }
  if buffer.count > limit {
    return (Data(), true)
  }
  return (buffer, false)
}

func utf16Offset(in text: String, index: String.Index) -> Int {
  return text.utf16.distance(from: text.startIndex, to: index)
}

let stdinResult = readStdinCapped(limit: maxInputBytes)
if stdinResult.exceeded {
  writeJSON([
    "available": false,
    "error": "InputTooLarge",
    "maxBytes": maxInputBytes,
  ])
  exit(2)
}

guard let rawString = String(data: stdinResult.data, encoding: .utf8) else {
  writeJSON([
    "available": false,
    "error": "InvalidUTF8",
  ])
  exit(1)
}

var task = "analyze"
var inputText = rawString
var targetLocale = ""

let trimmed = rawString.trimmingCharacters(in: .whitespacesAndNewlines)
if trimmed.hasPrefix("{") {
  if let jsonData = trimmed.data(using: .utf8),
     let parsed = try? JSONSerialization.jsonObject(with: jsonData, options: []) as? [String: Any] {
    if let parsedTask = parsed["task"] as? String, !parsedTask.isEmpty {
      task = parsedTask
    }
    if let parsedText = parsed["text"] as? String {
      inputText = parsedText
    } else {
      inputText = ""
    }
    if let parsedLocale = parsed["targetLocale"] as? String {
      targetLocale = parsedLocale
    }
  }
}

let inputByteCount = inputText.utf8.count
if inputByteCount > maxInputBytes {
  writeJSON([
    "available": false,
    "error": "InputTooLarge",
    "maxBytes": maxInputBytes,
  ])
  exit(2)
}

let recognizer = NLLanguageRecognizer()
recognizer.processString(inputText)
let dominant = recognizer.dominantLanguage
let languageCode = dominant?.rawValue ?? "und"
let hypotheses = recognizer.languageHypotheses(withMaximum: 3)
let rawConfidence = dominant.flatMap { hypotheses[$0] } ?? 0.0
let confidence = (rawConfidence * 10000.0).rounded() / 10000.0

let wordTokenizer = NLTokenizer(unit: .word)
wordTokenizer.string = inputText
var wordCount = 0
var totalWordChars = 0
wordTokenizer.enumerateTokens(in: inputText.startIndex..<inputText.endIndex) { range, _ in
  wordCount += 1
  totalWordChars += inputText[range].count
  return true
}

let sentenceTokenizer = NLTokenizer(unit: .sentence)
sentenceTokenizer.string = inputText
var sentenceCount = 0
sentenceTokenizer.enumerateTokens(in: inputText.startIndex..<inputText.endIndex) { range, _ in
  let snippet = inputText[range].trimmingCharacters(in: .whitespacesAndNewlines)
  if !snippet.isEmpty {
    sentenceCount += 1
  }
  return true
}

let tagger = NLTagger(tagSchemes: [.lexicalClass, .nameType])
tagger.string = inputText
let fullRange = inputText.startIndex..<inputText.endIndex
if let dominantLanguage = dominant, !inputText.isEmpty {
  tagger.setLanguage(dominantLanguage, range: fullRange)
}

var tokens: [[String: Any]] = []
var lexicalClassCounts: [String: Int] = [:]
let maxReportedTokens = 128

tagger.enumerateTags(
  in: fullRange,
  unit: .word,
  scheme: .lexicalClass,
  options: [.omitWhitespace, .omitPunctuation]
) { tag, tokenRange in
  let label = tag?.rawValue ?? "OtherWord"
  lexicalClassCounts[label, default: 0] += 1
  if tokens.count < maxReportedTokens {
    tokens.append([
      "text": String(inputText[tokenRange]),
      "lexicalClass": label,
      "start": utf16Offset(in: inputText, index: tokenRange.lowerBound),
      "end": utf16Offset(in: inputText, index: tokenRange.upperBound),
    ])
  }
  return true
}

let entityTags: Set<NLTag> = [.personalName, .placeName, .organizationName]
var entities: [[String: Any]] = []
let maxReportedEntities = 64

tagger.enumerateTags(
  in: fullRange,
  unit: .word,
  scheme: .nameType,
  options: [.omitWhitespace, .omitPunctuation, .joinNames]
) { tag, tokenRange in
  if let nlTag = tag, entityTags.contains(nlTag), entities.count < maxReportedEntities {
    entities.append([
      "text": String(inputText[tokenRange]),
      "type": nlTag.rawValue,
      "start": utf16Offset(in: inputText, index: tokenRange.lowerBound),
      "end": utf16Offset(in: inputText, index: tokenRange.upperBound),
    ])
  }
  return true
}

let averageWordLength: Double
if wordCount > 0 {
  averageWordLength = ((Double(totalWordChars) / Double(wordCount)) * 100.0).rounded() / 100.0
} else {
  averageWordLength = 0.0
}

var summaryMetrics: [String: Any] = [
  "averageWordLength": averageWordLength,
  "byteLength": inputByteCount,
  "characterCount": inputText.count,
  "entityCount": entities.count,
  "lexicalClassCounts": lexicalClassCounts,
  "sentenceCount": sentenceCount,
  "task": task,
  "wordCount": wordCount,
]
if !targetLocale.isEmpty {
  summaryMetrics["targetLocale"] = targetLocale
}

writeJSON([
  "available": true,
  "platform": "darwin",
  "language": languageCode,
  "confidence": confidence,
  "tokenCount": wordCount,
  "sentenceCount": sentenceCount,
  "tokens": tokens,
  "entities": entities,
  "summaryMetrics": summaryMetrics,
])
