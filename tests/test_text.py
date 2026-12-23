from app import text as t


def test_abbreviations_and_initials_do_not_end_sentences():
    assert t.split_sentences("Dr. Smith met J. Doe at 5 p.m. on Monday. They left, e.g. by bus. Done!") == [
        "Dr. Smith met J. Doe at 5 p.m. on Monday.", "They left, e.g. by bus.", "Done!"]


def test_decimals_citations_and_quotes():
    assert t.split_sentences('It cost 3.5 million.[12] He said "Stop." Then he (d. 1003) left.') == [
        "It cost 3.5 million.[12]", 'He said "Stop."', "Then he (d. 1003) left."]


def test_arabic_and_chinese():
    assert len(t.split_sentences("كيف حالك؟ أنا بخير. شكرا")) == 3
    assert t.split_sentences("你好。今天天气很好！") == ["你好。", "今天天气很好！"]


def test_long_sentences_are_cut_without_losing_words():
    text = "word, " * 300
    parts = t.split_sentences(text)
    assert all(len(p) <= t.MAX_SENTENCE for p in parts)
    assert " ".join(parts) == text.strip()
    assert "".join(t.split_sentences("x" * 1000)) == "x" * 1000


def test_speech_text():
    assert t.for_speech("Dr. Who[3] & co, e.g. https://www.bbc.co.uk/a/b?c=1", "en") == (
        "Doctor Who and co, for example, bbc.co.uk")


def test_scripts():
    assert t.mostly_latin("Hello") and t.mostly_latin("1984") and not t.mostly_latin("مرحبا")
