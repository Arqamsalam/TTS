"""Turn raw text into sentences, and sentences into something a voice can say."""
import re
import unicodedata

from langdetect import DetectorFactory, LangDetectException, detect

DetectorFactory.seed = 0

MAX_SENTENCE = 350  # voices rush or cut off on longer inputs

_END = re.compile(
    r"[.!?…؟۔।]+[\"'”’»)\]]*(?:\[\d+\])*(?=\s|$)"  # needs a space after it
    r"|[。！？]+[”’」』）]*"  # Chinese and Japanese do not use spaces
)
_ABBREVIATIONS = {
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e",
    "fig", "no", "vol", "pp", "p", "ed", "eds", "cf", "al", "approx", "dept",
    "inc", "ltd", "co", "corp", "gen", "rev", "hon", "capt", "sgt",
    "b", "d", "c", "ca", "r", "fl",  # born, died, circa, reigned, flourished
}
# These often finish a sentence too, so a capital letter after them means a break.
_CAN_END = {"etc", "inc", "ltd", "co", "corp", "jr", "sr", "al"}


def clean(text: str) -> str:
    """Collapse whitespace and drop invisible characters."""
    text = text.replace("\u00ad", "")
    text = "".join(c for c in text if c in "\n\t\u200c\u200d" or unicodedata.category(c)[0] != "C")
    return re.sub(r"\s+", " ", text).strip()


def _is_real_end(text: str, match: re.Match) -> bool:
    if match.group()[0] != ".":
        return True
    following = text[match.end():].lstrip()
    if not following:
        return True
    if following[0].islower():
        return False
    word = re.split(r"[\s(\[\"“]", text[: match.start()])[-1]
    if len(word) == 1 and word.isalpha() and word.isupper() and word != "I":
        return False  # an initial, as in "J. Smith"
    word = word.lower()
    return word not in _ABBREVIATIONS or word in _CAN_END


def _shorten(sentence: str) -> list[str]:
    """Break an overlong sentence at the last comma-like mark, or space, that fits."""
    parts = []
    while len(sentence) > MAX_SENTENCE:
        window = sentence[:MAX_SENTENCE]
        cut = max(window.rfind(mark) for mark in (", ", "; ", ": ", " – ", " — ", "، ", "؛ ", "，", "、"))
        if cut < MAX_SENTENCE // 3:
            cut = window.rfind(" ")
        cut = cut + 1 if cut > 0 else MAX_SENTENCE
        parts.append(sentence[:cut].strip())
        sentence = sentence[cut:].strip()
    return [*parts, sentence] if sentence else parts


def split_sentences(text: str) -> list[str]:
    text = clean(text)
    sentences, start = [], 0
    for match in _END.finditer(text):
        if _is_real_end(text, match):
            sentences.append(text[start: match.end()].strip())
            start = match.end()
    sentences.append(text[start:].strip())
    return [part for s in sentences if s for part in _shorten(s)]


def detect_language(text: str) -> str:
    try:
        return detect(text[:4000]).split("-")[0]
    except LangDetectException:
        return "en"


def is_rtl(language: str) -> bool:
    return language in {"ar", "fa", "he", "ur"}


_SPOKEN_EN = [
    (r"\bDr\.(?=\s+[A-Z])", "Doctor"),
    (r"\bProf\.", "Professor"),
    (r"\bMr\.", "Mister"),
    (r"\bMrs\.", "Missus"),
    (r"\be\.g\.,?", "for example,"),
    (r"\bi\.e\.,?", "that is,"),
    (r"\bvs\.", "versus"),
    (r"\betc\.", "et cetera."),
    (r"\s&\s", " and "),
]


_MONEY = {"$": ("dollar", "dollars", "cents"), "£": ("pound", "pounds", "pence"), "€": ("euro", "euros", "cents")}


def _say_money(match: re.Match) -> str:
    sign, whole, part, scale = match.groups()
    one, many, small = _MONEY[sign]
    main = f"{whole}{scale or ''} {one if whole == '1' and not scale else many}"
    return f"{main} and {int(part)} {small}" if part and part != "00" else main


def _say_year(match: re.Match) -> str:
    first, last, ending = match.groups()
    if first == "20" and last < "10":
        return match.group()
    if last == "00":
        return f"{first} hundred{ending}"
    return f"{first} {f'oh {int(last)}' if last < '10' else last}{ending}"


def _say_numbers(text: str) -> str:
    """Prices, years and ranges, which the voices would otherwise read sign by sign. The website does the same."""
    text = re.sub(r"([$£€]\d{1,3})((?:,\d{3})+)", lambda m: m[1] + m[2].replace(",", ""), text)
    text = re.sub(r"([$£€])(\d+(?:\.\d(?!\d)|\.\d+(?= (?:hundred|thousand|million|billion|trillion)))?)(?:\.(\d\d))?(?!\d|\.\d)"
                  r"( (?:hundred|thousand|million|billion|trillion))?", _say_money, text)
    text = re.sub(r"(?<![\d.$£€])(1[1-9]|20)(\d\d)(s?)(?![\d.]\d|\d| (?:dollars|pounds|euros))", _say_year, text)
    text = re.sub(r"(?<=\d),(?=\d{3})", "", text)
    return re.sub(r"(\d)\s*[–-]\s*(?=\d)", r"\1 to ", text)


def for_speech(text: str, language: str) -> str:
    """What the voice is given. The page still shows the original sentence."""
    text = re.sub(r"\[(?:\d+|[a-z]|citation needed|note \d+)\s*\]", "", text)
    text = re.sub(r"https?://(?:www\.)?([^\s/)\]]+)[^\s)\]]*", r"\1", text)
    text = re.sub(r"[*_#`|~^<>]+", " ", text)
    if language == "en":
        for pattern, spoken in _SPOKEN_EN:
            text = re.sub(pattern, spoken, text)
        text = _say_numbers(text)
    return clean(text)


def is_speakable(text: str) -> bool:
    return any(c.isalnum() for c in text)


def mostly_latin(text: str) -> bool:
    letters = [c for c in text if c.isalpha()]
    latin = sum("LATIN" in unicodedata.name(c, "") for c in letters)
    return not letters or latin >= len(letters) / 2
