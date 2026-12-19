-- Candidates only. A maintainer must adjudicate labels and validity before
-- adding any item to evals/golden_cases.json.
SELECT json_object(
  'id', 'library-' || id || '-v' || version,
  'family', 'library-' || id,
  'category', 'public_claim',
  'input_type', 'text',
  'input', text,
  'expected_overall_tier', json_array(tier),
  'expected_min_claims', 1,
  'expected_max_claims', 1,
  'reference_date', as_of_date,
  'expect_abstention', json(CASE tier WHEN 'UNVERIFIED' THEN 'true' ELSE 'false' END),
  'expected_claims', json_array(json_object(
    'markers', json_array(text),
    'tiers', json_array(tier),
    'sources', (SELECT json_group_array(json_object(
      'url', json_extract(value, '$.url'), 'stance', json_extract(value, '$.stance')
    )) FROM json_each(sources))
  ))
) AS candidate
FROM library_current ORDER BY id;
