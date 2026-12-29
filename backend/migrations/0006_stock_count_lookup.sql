-- Historical duplicates remain visible until they are reviewed.
CREATE INDEX stock_count_lines_variance_item ON stock_count_lines(branch_id,inventory_item_id,id)
    WHERE variance <> 0;
